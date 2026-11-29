export function rateLimit(_name: string, _max: number, _seconds: number) {
  return (_req: unknown, _res: unknown, next: () => void) => next();
}

export function validate(_schema: string) {
  return (_req: unknown, _res: unknown, next: () => void) => next();
}
