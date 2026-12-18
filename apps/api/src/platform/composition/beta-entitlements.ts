/**
 * The beta's entitlement adapter (DEC-M8-40). Until plans exist, every learner is granted the one capability the practice check needs: `SOLUTION_DEPTH_FULL`, which is
 * what lets a solution say why the option a learner chose is tempting (Track P, P-2). Nothing else is granted, so a capability named by a later feature is refused here
 * until someone decides it; and the content context's own refusal (402) is untouched, because it is the port that decides and this is only the answer the port is given.
 *
 * It is a named class in the composition root, on purpose: plans will replace this one file, and nothing under `contexts/` knows a beta is on.
 */
export const BETA_GRANTED_CAPABILITIES: readonly string[] = ['SOLUTION_DEPTH_FULL'];

export class BetaEntitlements {
  async allows(_principal: { readonly id: string }, capability: string): Promise<boolean> {
    return BETA_GRANTED_CAPABILITIES.includes(capability);
  }
}
