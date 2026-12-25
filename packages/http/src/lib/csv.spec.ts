import { readCsv } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { csv, provideHttp, provideRoutes, routes, upload } from '../index.js';
import { testClient } from '../testing.js';

const Product = z.object({ sku: z.string(), price: z.coerce.number() });

const tree = routes('/products', (r) => [
  r.get('/', {
    handler: () =>
      csv([{ sku: 'a', price: 1.5 }], {
        filename: 'products.csv',
        columns: { price: 'Price', sku: 'SKU' },
        headers: { 'cache-control': 'no-store' },
      }),
  }),
  r.post('/', {
    body: upload({ limit: '1mb', types: ['text/csv'] }),
    handler: async ({ body }) => {
      const problems: string[] = [];
      const products: z.infer<typeof Product>[] = [];
      for await (const product of readCsv(body, {
        schema: Product,
        invalid: ({ message }) => problems.push(message),
      })) {
        products.push(product);
      }
      return { products, problems: problems.length };
    },
  }),
]);

it('downloads and uploads CSV', async () => {
  await using app = await createTestApplication({
    providers: [provideRoutes(tree), provideHttp()],
  });
  const client = testClient(app);
  const download = await client.get('/products');
  expect(await download.text()).toBe('Price,SKU\r\n1.5,a\r\n');
  expect(Object.fromEntries(download.headers)).toMatchObject({
    'content-type': 'text/csv; charset=utf-8',
    'cache-control': 'no-store',
    'content-disposition': expect.stringContaining('products.csv'),
  });
  const response = await client.fetch('/products', {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: 'sku,price\na,1.5\nb,x\n',
  });
  expect(await response.json()).toEqual({
    products: [{ sku: 'a', price: 1.5 }],
    problems: 1,
  });
});
