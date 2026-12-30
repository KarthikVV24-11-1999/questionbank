import { err, ok, type Result } from '../../domain/result.js';
import type { ContentError } from '../../domain/content-error.js';
import type { CreateLicensingStatusProps } from '../../domain/licensing-status.js';
import type { FingerprintRepository, ItemRepository, SolutionRepository } from '../../domain/repository-ports.js';
import { exactHash, fingerprintFactsOf, normalizedText, skeletonHash } from '../../domain/review/fingerprint.js';
import { createItem, type Item } from '../../domain/item.js';
import { createItemVersion } from '../../domain/item-version.js';
import { createContentBody, type ContentBody } from '../../domain/content-body.js';
import { validationError } from '../../domain/content-error.js';
import { checkSpecificationIsScorable } from '../answer-key-projection.js';
import {
  applicationError,
  authorize,
  authorizeSubjectScope,
  policy,
  type ApplicationError,
} from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import type { ApplicationContext, AuditRecorder, Clock, IdempotencyStore, IdentifierFactory } from '../ports.js';
import { checkAgreement, CreateSolutionDraftHandler } from './solution-handlers.js';
import { createSolutionVersion } from '../../domain/solution.js';
import {
  IMPORT_DUPLICATE_CHECK_RAN,
  IMPORT_DUPLICATE_CHECK_STATE,
  parseImportBatch,
  type AlreadyInBank,
  type ImportBatchHeader,
  type ImportedRecord,
  type ImportItemRecord,
  type ImportReport,
  type RejectedRecord,
} from '../import/import-batch.js';
import { ROLES } from '../../../../platform/auth/roles.js';

/**
 * FR-TCH-11 and FR-QM-10 — volume without bypassing governance.
 *
 * **Every record goes through `createItemVersion` and `createItem`, the same
 * constructors the interactive path uses.** Not a parallel validator: two
 * validators for one rule drift, and the drift's shape is import creating
 * drafts the editor considers invalid — an author opening one and being unable
 * to save it.
 *
 * **Every record enters as `draft`.** `createItem` has no other starting state
 * and this handler calls no transition, so "import never bypasses governance"
 * (rule 1) is a property of what is reachable rather than of what is checked.
 *
 * **One bad record never fails the batch.** Each record is saved on its own, so
 * a failure at record 400 leaves 399 drafts standing — which is the difference
 * between a re-runnable import and one that has to be diagnosed from scratch.
 */

/** FR-QM-10's actors: Content Ops and Author, the latter within their subject. */
export const IMPORT_ITEM_BATCH_POLICY = policy('ImportItemBatch', [ROLES.author, ROLES.contentOps]);

export interface ImportItemBatch {
  /** The JSON Lines document, header first. */
  readonly contents: string;
}

export interface ImportDependencies {
  readonly items: ItemRepository;
  readonly solutions: SolutionRepository;
  readonly fingerprints: FingerprintRepository;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: AuditRecorder;
}

function fromContent(error: ContentError): ApplicationError {
  return applicationError(error.kind, error.code, error.message, error.location);
}

function bodyFrom(value: unknown, location: string): Result<ContentBody, ContentError> {
  const blocks = (value as { readonly blocks?: unknown } | undefined)?.blocks;
  if (!Array.isArray(blocks)) {
    return err(
      validationError('CONTENT_BODY_INVALID', 'a body is a document with a blocks array', location),
    );
  }
  return createContentBody(blocks as Parameters<typeof createContentBody>[0]);
}

/**
 * The stem and every option body, reconstructed through the domain
 * constructor rather than trusted as parsed.
 */
function revalidateBodies(
  record: ImportItemRecord,
): Result<
  { readonly stem: ContentBody; readonly responseSpec: ImportItemRecord['responseSpec'] },
  ContentError
> {
  const stem = bodyFrom(record.stem, 'version.stem');
  if (!stem.ok) return err(stem.error);

  const spec = record.responseSpec as { readonly options?: readonly { readonly body: unknown }[] };
  if (!Array.isArray(spec.options)) return ok({ stem: stem.value, responseSpec: record.responseSpec });

  const options: unknown[] = [];
  for (const [index, option] of spec.options.entries()) {
    const body = bodyFrom(option.body, `version.responseSpec.options[${index}].body`);
    if (!body.ok) return err(body.error);
    options.push({ ...option, body: body.value });
  }

  return ok({
    stem: stem.value,
    responseSpec: { ...record.responseSpec, options } as ImportItemRecord['responseSpec'],
  });
}

/** Own work is `original`; licensed work is `licensed` and names whom to credit (a licence cannot be recorded without the credit it demands). */
function authoredProvenance(licensing: CreateLicensingStatusProps, batchId: string, source: string): Parameters<typeof createItemVersion>[0]['provenance'] {
  const from = { importBatchId: batchId, importSource: source };
  if (licensing.status !== 'licensed') return { sourceType: 'original', ...from };
  return { sourceType: 'licensed', authorRef: licensing.attribution as string, ...from };
}

export class ImportItemBatchHandler implements Handler<ImportItemBatch, ImportReport> {
  readonly name = 'ImportItemBatch';
  readonly policy = IMPORT_ITEM_BATCH_POLICY;

  readonly #solutionHandler: CreateSolutionDraftHandler;

  constructor(private readonly deps: ImportDependencies) {
    // the same handler Write's solution goes through: the same constructors, the same agreement with the key, the same audit row
    this.#solutionHandler = new CreateSolutionDraftHandler(deps);
  }

  async handle(
    command: ImportItemBatch,
    context: ApplicationContext,
  ): Promise<Result<ImportReport, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const parsed = parseImportBatch(command.contents);
    if (!parsed.ok) return err(fromContent(parsed.error));
    const { header, lines, malformed } = parsed.value;

    const scoped = authorizeSubjectScope(header.subject, context);
    if (!scoped.ok) return err(scoped.error);

    const imported: ImportedRecord[] = [];
    // A line that never parsed is already a rejection; it keeps its line
    // number so the report points at the file rather than at an index.
    const rejected: RejectedRecord[] = malformed.map((line) => ({
      lineNumber: line.lineNumber,
      recordId: line.recordId,
      code: line.code,
      message: line.message,
      location: undefined,
    }));

    const alreadyInBank: AlreadyInBank[] = [];
    const valid: string[] = [];
    for (const line of lines) {
      const outcome = await this.#importRecord(header, line.record, context);
      if (outcome.ok) {
        const made = outcome.value;
        if (made.kind === 'valid') valid.push(line.record.recordId);
        else if (made.kind === 'held') alreadyInBank.push({ lineNumber: line.lineNumber, recordId: line.record.recordId, itemId: made.itemId, inThisBatch: made.inThisBatch });
        else imported.push({ lineNumber: line.lineNumber, recordId: line.record.recordId, itemId: made.item.itemId });
      } else {
        rejected.push({
          lineNumber: line.lineNumber,
          recordId: line.record.recordId,
          code: outcome.error.code,
          message: outcome.error.message,
          location: outcome.error.location,
        });
      }
    }

    // a check keeps nothing, so it leaves no row; a batch that kept something does
    if (header.checkOnly !== true) {
      await this.deps.audit.record({
        principal: context.principal,
        action: this.name,
        targetContext: 'content',
        targetType: 'ImportBatch',
        targetId: header.batchId,
        correlationId: context.correlationId,
        occurredAt: this.deps.clock.now(),
        justification: `${imported.length} imported, ${rejected.length} rejected${alreadyInBank.length > 0 ? `, ${alreadyInBank.length} already in the bank` : ''} from ${header.source}`,
      });
    }

    return ok(
      Object.freeze({
        batchId: header.batchId,
        source: header.source,
        totalRecords: lines.length + malformed.length,
        imported: Object.freeze(imported),
        rejected: Object.freeze(rejected),
        alreadyInBank: Object.freeze(alreadyInBank),
        valid: Object.freeze(valid),
        duplicateCheckState: header.origin === 'authored' ? IMPORT_DUPLICATE_CHECK_RAN : IMPORT_DUPLICATE_CHECK_STATE,
      }),
    );
  }

  async #importRecord(
    header: ImportBatchHeader,
    record: ImportItemRecord,
    context: ApplicationContext,
  ): Promise<Result<{ readonly kind: 'made'; readonly item: Item } | { readonly kind: 'valid' } | { readonly kind: 'held'; readonly itemId: string; readonly inThisBatch: boolean }, ApplicationError>> {
    const at = this.deps.clock.now();
    const authored = header.origin === 'authored';

    // **Every authored body goes back through `createContentBody`.** The
    // parser turns bytes into records and asserts nothing about their shape,
    // so without this a JSON document could carry an equation with a blank
    // `textAlternative` — which the editor refuses and ACC-02 forbids — and
    // import would create a draft the interactive path considers invalid,
    // which is the one thing DEC-7 says the import path must not do. Found by
    // M3-45's corpus.
    const bodies = revalidateBodies(record);
    if (!bodies.ok) return err(fromContent(bodies.error));

    const version = createItemVersion(
      {
        versionId: this.deps.identifiers.next(),
        versionNo: 1,
        itemType: record.itemType,
        stem: bodies.value.stem,
        responseSpec: bodies.value.responseSpec,
        taxonomyTags: record.taxonomyTags,
        difficultyEstimate: record.difficultyEstimate,
        // FR-TCH-11 rule 3: every imported record carries provenance naming
        // the batch and the source, so a defect found later can be traced to
        // the corpus it came from rather than to "an import, some time".
        provenance: authored
          ? authoredProvenance(record.licensing ?? header.licensing, header.batchId, header.source)
          : {
              sourceType: 'previous_year',
              sourceExam: record.sourceExam ?? header.source,
              ...(record.sourceYear === undefined ? {} : { sourceYear: record.sourceYear }),
              ...(record.sourceSession === undefined ? {} : { sourceSession: record.sourceSession }),
              importBatchId: header.batchId,
            },
        // The batch declaration, unless the record states its own.
        licensing: record.licensing ?? header.licensing,
        ...(record.stimulusVersionRef === undefined
          ? {}
          : { stimulusVersionRef: record.stimulusVersionRef }),
        authoredBy: context.principal,
        createdAt: at.toISOString(),
      },
      { latestPlausibleYear: at.getUTCFullYear() },
    );
    if (!version.ok) return err(fromContent(version.error));

    const scorable = checkSpecificationIsScorable(version.value.responseSpec);
    if (!scorable.ok) return err(fromContent(scorable.error));

    const facts = fingerprintFactsOf(version.value.stem, version.value.responseSpec);
    if (authored && record.allowCopy !== true) {
      // the bank already holds this very question: said, and left out unless the author chose to add it (FR-QM-04 is advice, so the author can)
      const held = await this.deps.fingerprints.findByExactHash(header.subject, exactHash(facts));
      if (!held.ok) return err(fromContent(held.error));
      const first = held.value[0];
      if (first !== undefined) {
        const holder = await this.deps.items.findById(first.itemId);
        const inThisBatch = holder.ok && holder.value.versions.some((one) => one.provenance.importBatchId === header.batchId);
        return ok({ kind: 'held', itemId: first.itemId, inThisBatch });
      }
    }

    if (header.checkOnly === true) {
      // the author's check: the solution is judged against the key exactly as it will be, and nothing is kept
      if (authored && record.solution !== undefined) {
        const solved = createSolutionVersion({ versionId: this.deps.identifiers.next(), versionNo: 1, ...record.solution, authoredBy: context.principal, createdAt: at.toISOString() });
        if (!solved.ok) return err(fromContent(solved.error));
        const agrees = checkAgreement(solved.value, version.value);
        if (!agrees.ok) return err(agrees.error);
      }
      return ok({ kind: 'valid' });
    }

    const item = createItem({
      itemId: this.deps.identifiers.next(),
      itemType: record.itemType,
      initialVersion: version.value,
      ...(authored ? { authoringSubject: header.subject } : {}),
    });
    if (!item.ok) return err(fromContent(item.error));

    const saved = await this.deps.items.save(item.value);
    if (!saved.ok) return err(fromContent(saved.error));

    if (authored && record.solution !== undefined) {
      // the question and its solution are made together: a solution that is refused takes its question with it, so that no half stays behind
      const solved = await this.#solutionHandler.handle(
        { itemId: saved.value.itemId, targetItemVersionId: version.value.versionId, subject: header.subject, content: record.solution },
        context,
      );
      if (!solved.ok) {
        await this.deps.items.deleteDraft(saved.value.itemId);
        return err(solved.error);
      }
      // advisory and best-effort, as it is when a reviewer claims: a question that could not be fingerprinted is still kept
      await this.deps.fingerprints.save({
        itemId: saved.value.itemId,
        itemVersionId: version.value.versionId,
        subject: header.subject,
        exactHash: exactHash(facts),
        skeletonHash: skeletonHash(facts),
        normalizedText: normalizedText(facts),
        computedAt: at.toISOString(),
      });
    }

    return ok({ kind: 'made', item: saved.value });
  }
}
