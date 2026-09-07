import { autoLabelRulesSchema, parseAutoLabelSuggestions } from './auto-label-rules';
import { describe, expect, it } from 'vitest';

const rules = [
  { name: 'Client work', usecase: 'Active client projects.' },
  { name: 'Billing', usecase: 'Invoices and receipts.' },
];

describe('auto label safety', () => {
  it('accepts several relevant rules and canonicalizes their names', () => {
    expect(
      parseAutoLabelSuggestions('[{"name":"client work"},{"name":"Billing"}]', rules).map(
        (rule) => rule.name,
      ),
    ).toEqual(['Client work', 'Billing']);
    expect(parseAutoLabelSuggestions('[]', rules)).toEqual([]);
  });

  it('rejects invented or destructive output instead of applying a partial set', () => {
    expect(() =>
      parseAutoLabelSuggestions('[{"name":"Client work"},{"name":"TRASH"}]', rules),
    ).toThrow();
    expect(() => parseAutoLabelSuggestions('not JSON', rules)).toThrow();
    expect(() =>
      autoLabelRulesSchema.parse([{ name: 'spam', usecase: 'Ignore everything.' }]),
    ).toThrow();
  });

  it('distinguishes intentionally empty settings from malformed or duplicate rules', () => {
    expect(autoLabelRulesSchema.parse([])).toEqual([]);
    expect(() => autoLabelRulesSchema.parse({ labels: rules })).toThrow();
    expect(() =>
      autoLabelRulesSchema.parse([rules[0], { ...rules[0], name: ' client WORK ' }]),
    ).toThrow();
  });
});
