export const client = {
  put: (path: string, body: unknown) =>
    fetch(path, { method: 'PUT', body: JSON.stringify(body) }),
};
