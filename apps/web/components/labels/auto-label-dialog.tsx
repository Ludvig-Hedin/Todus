import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { AutoLabelPreview } from './auto-label-preview';
import { useTRPC } from '@/providers/query-provider';
import { Textarea } from '@/components/ui/textarea';
import { useEffect, useRef, useState } from 'react';
import { useSettings } from '@/hooks/use-settings';
import type { Outputs } from '@zero/server/trpc';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';

type LabelRule = Outputs['brain']['getLabels'][number];
type DraftRule = LabelRule & { clientId: number };

const AGENCY_RULES: LabelRule[] = [
  {
    name: 'Clients',
    usecase:
      'Client or project work that asks for a reply, decision, approval, feedback, deliverable or next step. Use the actual project context in the message. Exclude generic sales pitches, promotions and newsletters.',
  },
  {
    name: 'Team',
    usecase:
      'People working with you who ask for a decision, review, assignment or help, or report a project blocker. Include direct team discussions and meaningful project comments. Exclude routine tool alerts without a request or decision.',
  },
  {
    name: 'Finance',
    usecase:
      'Invoices, receipts, payments, expenses, contracts or business administration that need tracking, review, approval or a response. Exclude offers to sell financial products and unrelated promotions.',
  },
  {
    name: 'Scheduling',
    usecase:
      'Real meeting invitations, booking confirmations, availability requests, rescheduling and cancellations relevant to your work. Exclude promotional event invitations and webinar marketing unless you have registered or agreed to attend.',
  },
  {
    name: 'Reading',
    usecase:
      'Newsletters, industry reading, product announcements and other information sent for reading with no personal action or reply needed. Exclude client requests, team decisions, bills and real scheduling changes.',
  },
];

const MAX_RULES = 50;
const MAX_NAME_LENGTH = 100;
const MAX_INSTRUCTIONS_LENGTH = 2000;

/** Rules belong to the active Gmail account; the automation switch is shared. */
export function AutoLabelDialog({
  accountEmail,
  accountId,
  selectedThreads,
}: {
  accountEmail: string;
  accountId: string;
  selectedThreads: string[];
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const settingsQuery = useSettings();
  const [open, setOpen] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const previewActive = useRef(false);
  const [rules, setRules] = useState<DraftRule[] | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const nextId = useRef(0);
  const rulesQuery = useQuery(trpc.brain.getLabels.queryOptions(undefined, { enabled: open }));
  const updateRules = useMutation(trpc.brain.updateLabels.mutationOptions());
  const updateSettings = useMutation(trpc.settings.save.mutationOptions());
  const policy = settingsQuery.data?.settings.assistantAutomationPolicy;
  const missingAgencyRules = AGENCY_RULES.filter(
    (starter) =>
      !rules?.some((rule) => rule.name.trim().toLowerCase() === starter.name.toLowerCase()),
  );

  useEffect(() => {
    if (
      !open ||
      rules !== null ||
      rulesQuery.isFetching ||
      rulesQuery.isError ||
      !rulesQuery.data
    ) {
      return;
    }
    setRules(rulesQuery.data.map((rule) => ({ ...rule, clientId: nextId.current++ })));
  }, [open, rules, rulesQuery.data, rulesQuery.isError, rulesQuery.isFetching]);

  const changeOpen = (next: boolean) => {
    if (updateRules.isPending || updateSettings.isPending) return;
    if (next) {
      setRules(null);
      setShowPreview(false);
      setSaveError(null);
    }
    previewActive.current = false;
    setOpen(next);
  };

  const saveRules = async () => {
    if (!rules || updateRules.isPending) return;
    const normalized = rules.map(({ name, usecase }) => ({
      name: name.trim(),
      usecase: usecase.trim(),
    }));
    if (normalized.some((rule) => !rule.name || !rule.usecase)) {
      setSaveError('Each label needs a name and instructions.');
      return;
    }
    if (new Set(normalized.map((rule) => rule.name.toLowerCase())).size !== normalized.length) {
      setSaveError('Give each label a different name.');
      return;
    }
    if (normalized.length > MAX_RULES) {
      setSaveError(`Keep at most ${MAX_RULES} label rules.`);
      return;
    }
    if (
      normalized.some(
        (rule) =>
          rule.name.length > MAX_NAME_LENGTH || rule.usecase.length > MAX_INSTRUCTIONS_LENGTH,
      )
    ) {
      setSaveError('Use up to 100 characters for each name and 2,000 for each instruction.');
      return;
    }
    if (
      normalized.some((rule) =>
        /^(INBOX|SENT|DRAFTS?|TRASH|SPAM|UNREAD|STARRED|IMPORTANT|SNOOZED|MUTED?|CATEGORY_.*)$/i.test(
          rule.name,
        ),
      )
    ) {
      setSaveError('Use your own label names. Gmail system labels cannot be used as rules.');
      return;
    }
    setSaveError(null);
    try {
      await updateRules.mutateAsync({ labels: normalized });
      queryClient.setQueryData(trpc.brain.getLabels.queryKey(), normalized);
      toast.success('Auto label rules saved');
      previewActive.current = false;
      setOpen(false);
    } catch {
      setSaveError('Could not save rules. Your changes are still here. Try again.');
    }
  };

  const changeEnabled = async (enabled: boolean) => {
    if (!policy || updateSettings.isPending) return;
    try {
      await updateSettings.mutateAsync({
        assistantAutomationPolicy: { ...policy, autoLabelThreads: enabled },
      });
      await queryClient.invalidateQueries(trpc.settings.get.queryFilter());
      toast.success(enabled ? 'Auto labeling enabled' : 'Auto labeling paused');
    } catch {
      toast.error('Could not change auto labeling. Please try again.');
    }
  };

  const editRule = (clientId: number, field: 'name' | 'usecase', value: string) => {
    setRules(
      (current) =>
        current?.map((rule) => (rule.clientId === clientId ? { ...rule, [field]: value } : rule)) ??
        null,
    );
    setSaveError(null);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-10 shrink-0 gap-1.5"
          aria-label="Auto label rules"
        >
          <Sparkles className="h-4 w-4" />
          <span className="hidden lg:inline">Auto label</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        showOverlay
        className="flex max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-xl flex-col gap-4 p-4 sm:p-6"
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Auto label</DialogTitle>
          <DialogDescription className="break-words">
            Tell Todus how to label new or updated mail for {accountEmail}. Saving rules does not
            relabel your mail history.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <div>
            <label htmlFor="auto-label-enabled" className="text-sm font-medium">
              Auto labeling
            </label>
            <p className="text-muted-foreground text-xs">
              This switch applies to all your accounts.
            </p>
            {(!policy || updateSettings.isPending) && !settingsQuery.isError && (
              <p role="status" className="text-muted-foreground text-xs">
                {updateSettings.isPending ? 'Saving status…' : 'Loading status…'}
              </p>
            )}
          </div>
          <Switch
            id="auto-label-enabled"
            checked={policy?.autoLabelThreads ?? false}
            onCheckedChange={(value) => void changeEnabled(value)}
            disabled={!policy || settingsQuery.isError || updateSettings.isPending}
          />
        </div>
        {settingsQuery.isError && (
          <div role="alert" className="text-destructive text-sm">
            Could not load auto labeling status.
            <Button
              variant="link"
              size="sm"
              onClick={() => void settingsQuery.refetch()}
              disabled={settingsQuery.isFetching}
            >
              {settingsQuery.isFetching ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap gap-2" aria-label="Auto label controls">
          <Button
            size="sm"
            variant={showPreview ? 'outline' : 'secondary'}
            onClick={() => {
              previewActive.current = false;
              setShowPreview(false);
            }}
          >
            Rules for future mail
          </Button>
          <Button
            size="sm"
            variant={showPreview ? 'secondary' : 'outline'}
            disabled={rules === null}
            onClick={() => {
              previewActive.current = true;
              setShowPreview(true);
            }}
          >
            Preview past mail
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {open && showPreview && rules !== null ? (
            <AutoLabelPreview
              active={previewActive}
              rules={rules}
              accountId={accountId}
              selectedThreads={selectedThreads}
            />
          ) : (
            <>
              {rules === null ? (
                rulesQuery.isError ? (
                  <div role="alert" className="space-y-2 text-sm">
                    <p>Could not load label rules.</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void rulesQuery.refetch()}
                      disabled={rulesQuery.isFetching}
                    >
                      {rulesQuery.isFetching ? 'Retrying…' : 'Retry'}
                    </Button>
                  </div>
                ) : (
                  <p
                    role="status"
                    className="text-muted-foreground flex items-center gap-2 py-6 text-sm"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading label rules…
                  </p>
                )
              ) : (
                <>
                  <div className="space-y-2 rounded-lg border p-3">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        updateRules.isPending ||
                        !missingAgencyRules.length ||
                        rules.length + missingAgencyRules.length > MAX_RULES
                      }
                      onClick={() => {
                        setRules((current) => [
                          ...(current ?? []),
                          ...missingAgencyRules.map((rule) => ({
                            ...rule,
                            clientId: nextId.current++,
                          })),
                        ]);
                        setSaveError(null);
                      }}
                    >
                      Add agency starter rules
                    </Button>
                    <p className="text-muted-foreground text-xs">
                      Add Clients, Team, Finance, Scheduling and Reading where their names are
                      missing. Review and edit these examples for your business. Existing rules stay
                      unchanged. Nothing is saved until you choose Save rules.
                    </p>
                    {rules.length + missingAgencyRules.length > MAX_RULES && (
                      <p className="text-muted-foreground text-xs">
                        Make room for {missingAgencyRules.length} starter rules before adding them.
                      </p>
                    )}
                  </div>
                  {rules.length === 0 && (
                    <p className="text-muted-foreground py-2 text-sm">
                      No rules. Saving this will stop auto labeling for this account.
                    </p>
                  )}
                  {rules.map((rule) => (
                    <div key={rule.clientId} className="space-y-2 rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`auto-label-name-${rule.clientId}`}
                          className="text-xs font-medium"
                        >
                          Label name
                        </label>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={`Remove rule ${rule.name || 'Untitled'}`}
                          disabled={updateRules.isPending}
                          onClick={() => {
                            setRules(
                              (current) =>
                                current?.filter((item) => item.clientId !== rule.clientId) ?? null,
                            );
                            setSaveError(null);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <Input
                        id={`auto-label-name-${rule.clientId}`}
                        value={rule.name}
                        maxLength={MAX_NAME_LENGTH}
                        placeholder="e.g. Client feedback"
                        onChange={(event) => editRule(rule.clientId, 'name', event.target.value)}
                        disabled={updateRules.isPending}
                      />
                      <label
                        htmlFor={`auto-label-usecase-${rule.clientId}`}
                        className="block text-xs font-medium"
                      >
                        Instructions
                      </label>
                      <Textarea
                        id={`auto-label-usecase-${rule.clientId}`}
                        value={rule.usecase}
                        maxLength={MAX_INSTRUCTIONS_LENGTH}
                        placeholder="Describe when to use this label and what to leave out."
                        onChange={(event) => editRule(rule.clientId, 'usecase', event.target.value)}
                        disabled={updateRules.isPending}
                        className="min-h-20 resize-y"
                      />
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={updateRules.isPending || rules.length >= MAX_RULES}
                    onClick={() => {
                      setRules((current) => [
                        ...(current ?? []),
                        { clientId: nextId.current++, name: '', usecase: '' },
                      ]);
                      setSaveError(null);
                    }}
                  >
                    <Plus className="h-4 w-4" /> Add label rule
                  </Button>
                  <p className="text-muted-foreground text-xs">
                    {rules.length} of {MAX_RULES} rules
                  </p>
                </>
              )}
            </>
          )}
        </div>
        {saveError && (
          <p role="alert" className="text-destructive text-sm">
            {saveError}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            onClick={() => changeOpen(false)}
            disabled={updateRules.isPending || updateSettings.isPending}
          >
            {showPreview ? 'Close' : 'Cancel'}
          </Button>
          {!showPreview && (
            <Button
              onClick={() => void saveRules()}
              disabled={rules === null || updateRules.isPending || updateSettings.isPending}
            >
              {updateRules.isPending ? 'Saving…' : 'Save rules'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
