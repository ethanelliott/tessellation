// Every server answers GET /users/:id with this body, among 20 other routes.
export const PORT = Number(process.env.PORT ?? 3999);
export const user = (id) => ({
  id,
  name: 'Ada Lovelace',
  roles: ['admin', 'author'],
  active: true,
});
export const filler = Array.from(
  { length: 20 },
  (_, i) => `/resource${i}/:id/items`,
);
