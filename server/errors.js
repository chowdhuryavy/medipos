export class HttpError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}
export const httpError = (status, message, data) => new HttpError(status, message, data);

// Setup problems (missing Vercel variables) are shown to the admin with their real cause.
export const configError = (message) => {
  const err = new Error(message);
  err.status = 503;
  err.expose = true;
  return err;
};
