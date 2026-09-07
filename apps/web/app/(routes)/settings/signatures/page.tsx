import { loadBrowserAccountSignature, resolveAccountSignature } from '@/lib/email-signature';
import { getAccountQueryClient, useTRPC, useTRPCClient } from '@/providers/query-provider';
import { Section, RowList, ToggleRow } from '@/components/settings/primitives';
import { useQueryClient, useIsRestoring } from '@tanstack/react-query';
import { useConnections } from '@/hooks/use-connections';
import { Textarea } from '@/components/ui/textarea';
import { useEffect, useRef, useState } from 'react';
import { useSettings } from '@/hooks/use-settings';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { m } from '@/paraglide/messages';
import { Mail } from 'lucide-react';
import { toast } from 'sonner';

export default function SignaturesPage() {
  const settingsQuery = useSettings({ freshOnMount: true });
  const isRestoringSettings = useIsRestoring();
  const connectionsQuery = useConnections();
  const { data: session } = useSession();
  const ownerId = session?.user.id ?? null;
  const ownerRef = useRef(ownerId);
  ownerRef.current = ownerId;
  useEffect(() => {
    ownerRef.current = ownerId;
    return () => {
      ownerRef.current = null;
    };
  }, [ownerId]);
  const connections = ownerId ? (connectionsQuery.data?.connections ?? []) : [];
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const [savingBrand, setSavingBrand] = useState(false);
  const settings = settingsQuery.data?.settings;
  const ready =
    !!ownerId &&
    settingsQuery.isSuccess &&
    connectionsQuery.isSuccess &&
    settingsQuery.isFetchedAfterMount &&
    !settingsQuery.isFetching &&
    !isRestoringSettings &&
    !settingsQuery.data?.settingsReadError;
  const signatures = settings?.accountSignatures ?? {};

  const refresh = () => {
    void settingsQuery.refetch();
    void connectionsQuery.refetch();
  };
  const handleToggle = async (checked: boolean) => {
    if (!ready || savingBrand) return;
    const owner = ownerId;
    setSavingBrand(true);
    try {
      await client.settings.save.mutate({ todusSignature: checked });
      if (ownerRef.current !== owner) return;
      for (const cache of [
        queryClient,
        ...connections.map((item) => getAccountQueryClient(item.id)),
      ]) {
        cache.setQueryData(trpc.settings.get.queryKey(), (current) =>
          current
            ? { ...current, settings: { ...current.settings, todusSignature: checked } }
            : current,
        );
        void cache.invalidateQueries({ queryKey: trpc.settings.get.queryKey() });
      }
      toast.success(m['common.settings.saved']());
    } catch {
      if (ownerRef.current === owner) toast.error(m['common.settings.failedToSave']());
    } finally {
      if (ownerRef.current === owner) setSavingBrand(false);
    }
  };

  const saveSignature = async (connectionId: string, value: string) => {
    if (!ready || !connections.some((item) => item.id === connectionId)) {
      throw new Error('Reload your account and settings before saving.');
    }
    const owner = ownerId;
    const result = await client.settings.saveSignature.mutate({ connectionId, value });
    if (ownerRef.current !== owner) return false;
    if (!result.success) throw new Error('The signature was not saved.');
    for (const cache of new Set([queryClient, getAccountQueryClient(connectionId)])) {
      cache.setQueryData(trpc.settings.get.queryKey(), (current) =>
        current
          ? {
              ...current,
              settings: {
                ...current.settings,
                accountSignatures: { ...current.settings.accountSignatures, [connectionId]: value },
              },
            }
          : current,
      );
      void cache.invalidateQueries({ queryKey: trpc.settings.get.queryKey() });
    }
    return true;
  };

  return (
    <div className="space-y-10">
      <Section
        title={m['pages.settings.signatures.title']()}
        description={m['pages.settings.signatures.description']()}
      >
        <RowList>
          <ToggleRow
            label={m['pages.settings.general.zeroSignature']()}
            description={m['pages.settings.general.zeroSignatureDescription']()}
            checked={settings?.todusSignature ?? true}
            onChange={handleToggle}
            disabled={!ready || savingBrand}
          />
        </RowList>
      </Section>
      <Section
        title="Per-account signatures"
        description="Save a signature for each mailbox. Saved signatures are available in Todus web on your other devices."
      >
        {!ready && (
          <div role="status" className="mb-3 space-y-2 text-sm">
            <p>
              {settingsQuery.isError ||
              connectionsQuery.isError ||
              settingsQuery.data?.settingsReadError
                ? 'Could not load your settings or accounts. Your edits are still here.'
                : 'Loading signatures…'}
            </p>
            <Button variant="outline" size="sm" onClick={refresh}>
              Retry
            </Button>
          </div>
        )}
        {ready && connections.length === 0 ? (
          <div className="border-border/60 rounded-md border border-dashed px-4 py-6 text-center">
            <Mail className="text-muted-foreground/50 mx-auto h-8 w-8" />
            <p className="text-muted-foreground mt-2 text-sm">No connected accounts</p>
            <p className="text-muted-foreground text-xs">
              Connect an account from Connections to set its signature.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {connections.map((connection) => (
              <SignatureEditor
                key={`${ownerId}:${connection.id}`}
                connectionId={connection.id}
                email={connection.email}
                name={connection.name}
                picture={connection.picture}
                signatures={signatures}
                ready={ready}
                save={saveSignature}
              />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

function SignatureEditor({
  connectionId,
  email,
  name,
  picture,
  signatures,
  ready,
  save,
}: {
  connectionId: string;
  email: string;
  name?: string | null;
  picture?: string | null;
  signatures: Record<string, string>;
  ready: boolean;
  save: (connectionId: string, value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState('');
  const [browserValue, setBrowserValue] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const resolved = resolveAccountSignature(signatures, connectionId, browserValue);
  useEffect(() => {
    if (!ready || dirty) return;
    const local = loadBrowserAccountSignature(connectionId);
    setBrowserValue(local);
    setValue(resolveAccountSignature(signatures, connectionId, local).text);
    setInitialized(true);
  }, [ready, signatures, connectionId, dirty]);

  const persist = async () => {
    if (!ready || saving || !initialized) return;
    setSaving(true);
    setError(null);
    try {
      if (!(await save(connectionId, value)) || !mounted.current) return;
      setDirty(false);
      toast.success('Signature saved');
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Could not save the signature. Your edits are still here.',
        );
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className="border-border/60 space-y-2 rounded-lg border px-3 py-3">
      <div className="flex items-center gap-2.5">
        {picture ? (
          <img src={picture} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
        ) : (
          <div className="bg-primary/10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full">
            <Mail className="h-3.5 w-3.5" />
          </div>
        )}
        <div className="min-w-0">
          {name && <p className="truncate text-sm font-medium leading-tight">{name}</p>}
          <p className="text-muted-foreground truncate text-xs leading-tight">{email}</p>
        </div>
      </div>
      <Textarea
        aria-label={`Signature for ${email}`}
        value={value}
        maxLength={10000}
        disabled={!initialized || saving}
        onChange={(event) => {
          setValue(event.target.value);
          setDirty(true);
          setError(null);
        }}
        placeholder={`e.g. Best,\n${name ?? email.split('@')[0]}`}
        className="min-h-[88px] resize-y text-sm"
      />
      <p className="text-muted-foreground text-xs">
        {dirty
          ? 'Unsaved changes'
          : resolved.source === 'server'
            ? 'Saved to your account. An empty signature turns off the personal signature.'
            : resolved.source === 'browser'
              ? 'Browser only. Save to use this signature on your other devices.'
              : 'No personal signature saved.'}
      </p>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!ready || !initialized || saving}
          onClick={() => void persist()}
        >
          {saving ? 'Saving…' : 'Save signature'}
        </Button>
        {browserValue !== null && (
          <Button
            size="sm"
            variant="outline"
            disabled={!ready || saving}
            onClick={() => {
              setValue(browserValue);
              setDirty(true);
              setError(null);
            }}
          >
            Import from this browser
          </Button>
        )}
      </div>
    </div>
  );
}
