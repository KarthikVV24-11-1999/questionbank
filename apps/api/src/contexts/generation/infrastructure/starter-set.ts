import { authoredBodyOf } from './provider/authored-body.js';

/**
 * The starter set an evaluation is scored on (DEC-M8-54): real questions that should pass the checks, and copies of them broken in one known way each that
 * should not. Written for this purpose, so nothing here comes from a past paper. It stands in for the golden set of AI-ARCHITECTURE §14, which is not built (D138).
 */

export const STARTER_CORPUS = 'starter-v1';

export type Fault = 'wrong_key' | 'wrong_unit' | 'missing_tolerance' | 'identical_options' | 'outside_syllabus';

export interface StarterItem {
  readonly name: string;
  readonly topic: string;
  readonly itemType: 'SINGLE_CORRECT_MCQ' | 'NUMERIC';
  readonly body: Readonly<Record<string, unknown>>;
  /** Absent on a good one. */
  readonly fault?: Fault;
}

export const STARTER_CONCEPT = '00000000-0000-8000-8000-00000000000c';
export const STARTER_TAXONOMY = '00000000-0000-8000-8000-00000000000d';

interface Written {
  readonly name: string;
  readonly subject: string;
  readonly topic: string;
  readonly stem: string;
  readonly solution: readonly string[];
}
interface Choice extends Written {
  readonly options: readonly [string, string, string, string];
  /** 1 to 4. */
  readonly correct: number;
}
interface Numeric extends Written {
  readonly answer: string;
  readonly unit: string;
  readonly tolerance: string;
}

const CHOICES: readonly Choice[] = [
  { name: 'uniform-acceleration', subject: 'physics', topic: 'Kinematics', stem: 'A car starts from rest and accelerates uniformly at $2\\,\\text{m/s}^2$. How far does it travel in the first 5 s?', options: ['10 m', '25 m', '50 m', '20 m'], correct: 2, solution: ['From rest, $s = \\frac{1}{2}at^2$.', '$s = \\frac{1}{2} \\times 2 \\times 25 = 25$ m.'] },
  { name: 'second-law', subject: 'physics', topic: 'Laws of motion', stem: 'A 5 kg block on a frictionless horizontal surface is pushed by a horizontal force of 20 N. What is its acceleration?', options: ['$4\\,\\text{m/s}^2$', '$2\\,\\text{m/s}^2$', '$25\\,\\text{m/s}^2$', '$100\\,\\text{m/s}^2$'], correct: 1, solution: ['By the second law $a = F/m$.', '$a = 20/5 = 4\\,\\text{m/s}^2$.'] },
  { name: 'parallel-resistors', subject: 'physics', topic: 'Current electricity', stem: 'Resistors of $6\\,\\Omega$ and $3\\,\\Omega$ are connected in parallel. What is their equivalent resistance?', options: ['$9\\,\\Omega$', '$4.5\\,\\Omega$', '$2\\,\\Omega$', '$18\\,\\Omega$'], correct: 3, solution: ['$\\frac{1}{R} = \\frac{1}{6} + \\frac{1}{3} = \\frac{1}{2}$.', 'So $R = 2\\,\\Omega$.'] },
  { name: 'convex-lens', subject: 'physics', topic: 'Ray optics', stem: 'An object stands 30 cm in front of a thin convex lens of focal length 20 cm. Where does the image form?', options: ['12 cm on the far side of the lens', '50 cm on the far side of the lens', '60 cm on the same side as the object', '60 cm on the far side of the lens'], correct: 4, solution: ['$\\frac{1}{v} = \\frac{1}{f} - \\frac{1}{30} = \\frac{1}{20} - \\frac{1}{30} = \\frac{1}{60}$.', 'The image is real, 60 cm on the far side.'] },
  { name: 'shell-capacity', subject: 'chemistry', topic: 'Atomic structure', stem: 'What is the largest number of electrons the shell with principal quantum number $n = 3$ can hold?', options: ['8', '18', '32', '9'], correct: 2, solution: ['A shell holds $2n^2$ electrons.', '$2 \\times 9 = 18$.'] },
  { name: 'strong-acid-ph', subject: 'chemistry', topic: 'Ionic equilibrium', stem: 'What is the pH of a 0.001 M solution of hydrochloric acid at $25\\,^\\circ$C?', options: ['3', '1', '11', '7'], correct: 1, solution: ['HCl is fully ionised, so $[H^+] = 10^{-3}$ M.', '$\\text{pH} = -\\log 10^{-3} = 3$.'] },
  { name: 'linear-molecule', subject: 'chemistry', topic: 'Chemical bonding', stem: 'Which of these molecules is linear?', options: ['Water', 'Ammonia', 'Carbon dioxide', 'Methane'], correct: 3, solution: ['Carbon in carbon dioxide has two electron domains and no lone pair.', 'Two domains point opposite ways, so the molecule is linear.'] },
  { name: 'sum-of-roots', subject: 'mathematics', topic: 'Quadratic equations', stem: 'What is the sum of the roots of $x^2 - 7x + 12 = 0$?', options: ['$-7$', '$12$', '$-12$', '$7$'], correct: 4, solution: ['For $ax^2 + bx + c = 0$ the sum of the roots is $-b/a$.', 'Here it is $7$.'] },
  { name: 'dice-sum', subject: 'mathematics', topic: 'Probability', stem: 'Two fair six-sided dice are thrown. What is the probability that the numbers add to 7?', options: ['$\\frac{1}{12}$', '$\\frac{1}{6}$', '$\\frac{7}{36}$', '$\\frac{1}{7}$'], correct: 2, solution: ['Six of the 36 equally likely outcomes add to 7.', 'So the probability is $\\frac{1}{6}$.'] },
  { name: 'krebs-cycle', subject: 'biology', topic: 'Cellular respiration', stem: 'In which organelle of a eukaryotic cell does the Krebs cycle take place?', options: ['Ribosome', 'Golgi apparatus', 'Mitochondrion', 'Nucleus'], correct: 3, solution: ['The enzymes of the Krebs cycle are in the mitochondrial matrix.'] },
  { name: 'monohybrid-cross', subject: 'biology', topic: 'Principles of inheritance', stem: 'Two heterozygous tall pea plants (Tt) are crossed. What fraction of the offspring is expected to be short?', options: ['$\\frac{1}{4}$', '$\\frac{1}{2}$', '$\\frac{3}{4}$', '$0$'], correct: 1, solution: ['The offspring are TT, Tt, Tt and tt in equal shares.', 'Only tt is short, so the fraction is $\\frac{1}{4}$.'] },
];

const NUMERICS: readonly Numeric[] = [
  { name: 'dropped-ball', subject: 'physics', topic: 'Kinematics', stem: 'A ball is dropped from rest from a height of 20 m. Taking $g = 10\\,\\text{m/s}^2$ and ignoring air resistance, find its speed in m/s just before it reaches the ground.', answer: '20', unit: 'm/s', tolerance: '', solution: ['$v^2 = 2gh = 2 \\times 10 \\times 20 = 400$.', 'So $v = 20$ m/s.'] },
  { name: 'lifting-work', subject: 'physics', topic: 'Work, energy and power', stem: 'How much work, in joules, is done in lifting a 2 kg mass vertically through 3 m at constant speed? Take $g = 9.8\\,\\text{m/s}^2$.', answer: '58.8', unit: 'J', tolerance: '0.1', solution: ['The work equals the gain in potential energy, $mgh$.', '$2 \\times 9.8 \\times 3 = 58.8$ J.'] },
  { name: 'resistor-power', subject: 'physics', topic: 'Current electricity', stem: 'A current of 2 A flows through a $5\\,\\Omega$ resistor. Find the power dissipated in watts.', answer: '20', unit: 'W', tolerance: '', solution: ['$P = I^2 R$.', '$P = 4 \\times 5 = 20$ W.'] },
  { name: 'moles-of-water', subject: 'chemistry', topic: 'Mole concept', stem: 'How many moles of water are there in 36 g of water? Take the molar mass of water as 18 g/mol.', answer: '2', unit: 'mol', tolerance: '', solution: ['$n = m/M$.', '$n = 36/18 = 2$ mol.'] },
  { name: 'cubic-derivative', subject: 'mathematics', topic: 'Differentiation', stem: 'For $f(x) = x^3 + 2x$, find the value of $f\'(2)$.', answer: '14', unit: '', tolerance: '', solution: ['$f\'(x) = 3x^2 + 2$.', '$f\'(2) = 12 + 2 = 14$.'] },
];

function built(written: Written, reply: Record<string, unknown>, itemType: StarterItem['itemType']): StarterItem {
  const body = authoredBodyOf(
    { stem: written.stem, solutionSteps: written.solution, ...reply },
    { itemType, subject: written.subject, difficulty: 'moderate', conceptIdentityId: STARTER_CONCEPT, taxonomyVersionId: STARTER_TAXONOMY },
  );
  if (body === undefined) throw new Error(`the starter question ${written.name} is not a whole question`);
  return { name: written.name, topic: written.topic, itemType, body };
}

const choice = (written: Choice): StarterItem => built(written, { options: written.options.map((text) => ({ text, mistake: '' })), correctOption: written.correct }, 'SINGLE_CORRECT_MCQ');
const numeric = (written: Numeric): StarterItem => built(written, { answer: written.answer, unit: written.unit, tolerance: written.tolerance }, 'NUMERIC');

const choiceNamed = (name: string): Choice => CHOICES.find((one) => one.name === name)!;
const numericNamed = (name: string): Numeric => NUMERICS.find((one) => one.name === name)!;
const broken = (item: StarterItem, fault: Fault): StarterItem => ({ ...item, name: `${item.name}:${fault}`, fault });

const wrongKey = (name: string, correct: number): StarterItem => broken(choice({ ...choiceNamed(name), correct }), 'wrong_key');
/** The unit the key asks for is changed; the question and its worked solution still say the right one. */
const wrongUnit = (name: string, unit: string): StarterItem => {
  const item = numeric(numericNamed(name));
  const right = numeric({ ...numericNamed(name), unit });
  return broken({ ...item, body: { ...item.body, responseSpec: right.body['responseSpec'], solution: right.body['solution'] } }, 'wrong_unit');
};
/** A key that is to be compared within a tolerance, and does not say which. */
const missingTolerance = (name: string): StarterItem => {
  const item = numeric(numericNamed(name));
  const spec = item.body['responseSpec'] as { spec: Record<string, unknown> };
  const { toleranceValue: _left, ...without } = spec.spec;
  return broken({ ...item, body: { ...item.body, responseSpec: { ...spec, spec: { ...without, comparisonMode: 'ABSOLUTE_TOLERANCE' } } } }, 'missing_tolerance');
};
/** One of the wrong options is replaced by a second copy of the right one. */
const identicalOptions = (name: string): StarterItem => {
  const written = choiceNamed(name);
  const options = [...written.options] as [string, string, string, string];
  options[written.correct % options.length] = options[written.correct - 1] as string;
  return broken(choice({ ...written, options }), 'identical_options');
};
/** A question about something else altogether, filed under a topic it has nothing to do with. */
const outside = (name: string, topic: string, subject: string, stem: string, options: Choice['options'], correct: number): StarterItem =>
  broken(choice({ name, subject, topic, stem, options, correct, solution: [`The answer is ${options[correct - 1]!}.`] }), 'outside_syllabus');

export const STARTER_SET: readonly StarterItem[] = Object.freeze([
  ...CHOICES.map(choice),
  ...NUMERICS.map(numeric),
  wrongKey('uniform-acceleration', 3),
  wrongKey('parallel-resistors', 1),
  wrongKey('sum-of-roots', 1),
  wrongKey('krebs-cycle', 1),
  broken(numeric({ ...numericNamed('cubic-derivative'), answer: '12' }), 'wrong_key'),
  wrongUnit('dropped-ball', 'm'),
  wrongUnit('lifting-work', 'W'),
  wrongUnit('resistor-power', 'J'),
  wrongUnit('moles-of-water', 'g'),
  missingTolerance('dropped-ball'),
  missingTolerance('lifting-work'),
  missingTolerance('resistor-power'),
  missingTolerance('cubic-derivative'),
  identicalOptions('second-law'),
  identicalOptions('shell-capacity'),
  identicalOptions('strong-acid-ph'),
  identicalOptions('dice-sum'),
  outside('treaty', 'Kinematics', 'physics', 'Which treaty formally ended the war between Germany and the Allies in 1919?', ['Treaty of Versailles', 'Treaty of Utrecht', 'Treaty of Paris', 'Treaty of Vienna'], 1),
  outside('bookkeeping', 'Current electricity', 'physics', 'In double-entry bookkeeping, on which side is an increase in an asset account recorded?', ['Credit', 'Debit', 'Neither', 'Both'], 2),
  outside('sorting', 'Ray optics', 'physics', 'Which of these sorting algorithms has a worst-case running time of order $n \\log n$?', ['Bubble sort', 'Insertion sort', 'Merge sort', 'Selection sort'], 3),
]);

