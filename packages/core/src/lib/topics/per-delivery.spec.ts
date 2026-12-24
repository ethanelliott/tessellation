import { describe, expect, it } from 'vitest';

import { defineTopic, Injector } from '../../index.js';
import { PerDelivery } from '../../integration.js';

const Numbers = defineTopic<number>('numbers', { replay: true });
const Doubled = defineTopic<number>('doubled', { replay: true });

describe('PerDelivery', () => {
  function counted(): { text: (value: number) => string; made: string[] } {
    const shared = new PerDelivery<string, string>();
    const made: string[] = [];
    const text = (value: number): string =>
      shared.get('text', () => {
        made.push(String(value));
        return String(value);
      });
    return { text, made };
  }

  it('does the work once for all subscribers of a value', () => {
    const topic = Injector.create({ providers: [] }).get(Numbers);
    const { text, made } = counted();
    const seen: string[] = [];
    topic.subscribe((value) => seen.push(text(value)));
    topic.subscribe((value) => seen.push(text(value)));

    topic.publish(1);
    topic.publish(1);

    expect(seen).toEqual(['1', '1', '1', '1']);
    expect(made).toEqual(['1', '1']);
  });

  it('keeps values apart when a subscriber publishes or subscribes', () => {
    const injector = Injector.create({ providers: [] });
    const numbers = injector.get(Numbers);
    const doubled = injector.get(Doubled);
    const { text } = counted();
    const seen: string[] = [];
    doubled.publish(100);
    numbers.subscribe((value) => seen.push(text(value)));
    numbers.subscribe((value) => {
      doubled.subscribe((other) => seen.push(text(other)));
      doubled.publish(value * 2);
    });
    numbers.subscribe((value) => seen.push(text(value)));

    numbers.publish(1);

    expect(seen).toEqual(['1', '100', '2', '1']);
  });

  it('repeats the work outside a delivery', () => {
    const { text, made } = counted();

    text(1);
    text(2);

    expect(made).toEqual(['1', '2']);
  });
});
