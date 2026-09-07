import { z } from 'zod';

const reservedLabel =
  /^(INBOX|SENT|DRAFTS?|TRASH|SPAM|UNREAD|STARRED|IMPORTANT|SNOOZED|MUTED?|CATEGORY_.*)$/i;

export const autoLabelRuleSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => !reservedLabel.test(name), {
      message: 'Choose a custom label name, not a system folder.',
    }),
  usecase: z.string().trim().min(1).max(2000),
});

export const autoLabelRulesSchema = z
  .array(autoLabelRuleSchema)
  .max(50)
  .superRefine((rules, ctx) => {
    const names = new Set<string>();
    rules.forEach((rule, index) => {
      const name = rule.name.toLowerCase();
      if (names.has(name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'name'],
          message: 'Label names must be unique.',
        });
      }
      names.add(name);
    });
  });

export type AutoLabelRule = z.infer<typeof autoLabelRuleSchema>;

/** Model output is untrusted. Only the exact configured labels can reach Gmail. */
export function parseAutoLabelSuggestions(response: unknown, rules: AutoLabelRule[]) {
  const decoded: unknown =
    typeof response === 'string'
      ? JSON.parse(
          response
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, ''),
        )
      : response;
  const suggestions = z
    .array(z.object({ name: z.string() }))
    .max(50)
    .parse(decoded);
  const allowed = new Map(rules.map((rule) => [rule.name.toLowerCase(), rule.name]));
  const names = new Set<string>();
  for (const suggestion of suggestions) {
    const name = allowed.get(suggestion.name.trim().toLowerCase());
    if (!name)
      throw new Error('AI returned a label outside the configured rules. No labels applied.');
    names.add(name);
  }
  return [...names].map((name) => ({ name, source: 'topic' }));
}
