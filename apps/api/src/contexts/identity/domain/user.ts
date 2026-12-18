export interface User {
  readonly userId: string;
  readonly email: string;
  readonly emailNormalized: string;
  readonly emailVerifiedAt: Date | null;
  readonly roles: readonly string[];
  /** The subjects an author or reviewer works in; narrows those roles and grants nothing of its own. Absent means none. */
  readonly subjects?: readonly string[];
  readonly disabledAt: Date | null;
  readonly createdAt: Date;
}
