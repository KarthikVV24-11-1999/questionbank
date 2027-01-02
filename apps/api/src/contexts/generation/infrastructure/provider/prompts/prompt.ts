/** One prompt as it is published: the words and the settings they were written for. Its digest covers all three, so a change to any is a new version. */
export interface Prompt {
  readonly effort: 'medium' | 'high' | 'xhigh';
  /** Room for thinking and the answer together. */
  readonly maxTokens: number;
  readonly system: string;
}
