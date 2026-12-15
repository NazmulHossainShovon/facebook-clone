/** An error whose message is safe and useful to show the user (stored on the failed job) */
export class DubError extends Error {
  constructor(message: string, public status = 422) {
    super(message);
  }
}
