import type { IdentityApi, SessionStatus } from '../api/identity-api.js';

/** The server's sign-in as a screen sees it: it keeps what it was asked and can be made to refuse any call, once. */
export class FakeIdentityApi implements IdentityApi {
  readonly calls: string[] = [];
  /** `true` while a session is in force; a login makes one and a logout ends it. */
  session = false;
  /** The next call to this method fails with this. */
  readonly refuse: Partial<Record<keyof IdentityApi, Error>> = {};
  /** The next `signedIn` fails with this, as a lost connection does. */
  private record(name: keyof IdentityApi, ...args: string[]): void {
    this.calls.push([name, ...args].join(' '));
    const refusal = this.refuse[name];
    if (refusal !== undefined) {
      delete this.refuse[name];
      throw refusal;
    }
  }

  /** Set when the session was ended by a later sign-in. */
  endedBy: SessionStatus['endedBy'] = null;
  async signedIn(): Promise<SessionStatus> {
    this.record('signedIn');
    return { signedIn: this.session, endedBy: this.session ? null : this.endedBy };
  }
  async register(email: string, password: string): Promise<void> {
    this.record('register', email, password);
  }
  async login(email: string, password: string): Promise<void> {
    this.record('login', email, password);
    this.session = true;
  }
  async logout(): Promise<void> {
    this.record('logout');
    this.session = false;
  }
  /** Set where the account signed in is a member of staff's alone. */
  staff = false;
  async staffOnly(): Promise<boolean> {
    const refusal = this.refuse.staffOnly;
    if (refusal !== undefined) throw refusal;
    return this.staff;
  }
  async resendVerification(): Promise<void> {
    this.record('resendVerification');
  }
  async verify(code: string): Promise<void> {
    this.record('verify', code);
  }
  async requestRecovery(email: string): Promise<void> {
    this.record('requestRecovery', email);
  }
  async reset(code: string, newPassword: string): Promise<void> {
    this.record('reset', code, newPassword);
  }
  async deleteAccount(password: string): Promise<void> {
    this.record('deleteAccount', password);
    this.session = false;
  }
}
