/** Something a client asked for that we will not do. Its code and message are safe to send back. */
export class Refused extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
