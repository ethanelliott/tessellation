interface SecuredRoute {
  readonly method: string;
  readonly path: string;
  readonly docs: { readonly secured: boolean };
}

export function checkStrategies(
  routes: readonly SecuredRoute[],
  strategies: readonly unknown[],
): void {
  const secured = routes.find(({ docs }) => docs.secured);
  if (strategies.length === 0 && secured !== undefined) {
    throw new Error(
      `${secured.method} ${secured.path} needs a signed-in caller, but nothing signs anyone in, so it would answer 401 to everyone. Add provideAuth() to providers.`,
    );
  }
}
