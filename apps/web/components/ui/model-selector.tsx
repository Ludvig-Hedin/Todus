/**
 * Compact AI model selector for the chat header.
 *
 * Two-tier selection: provider → model. When "Ollama" is selected, the model
 * list is fetched dynamically from the local Ollama API. For cloud providers,
 * we show a curated list of common models.
 *
 * The selection is persisted to user settings via tRPC on change.
 */

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useOllamaModels, useOllamaStatus } from '@/hooks/use-ollama';
import { normalizeAISelection } from '@/lib/ai-models';
import { AI_TEXT_MODELS, DEFAULT_AI_MODEL } from '@zero/shared';
import { useSettings } from '@/hooks/use-settings';
import { useTRPC } from '@/providers/query-provider';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, useCallback, useRef } from 'react';
import { cn } from '@/lib/utils';
import { Bot, Cloud, CircleAlert } from 'lucide-react';
import { toast } from 'sonner';

// The same cloud catalog is used by web, iOS and macOS.
const commonModels = AI_TEXT_MODELS.map((model) => ({ id: model.id, label: model.name }));
const CLOUD_MODELS: Record<string, { id: string; label: string }[]> = {
  openai: commonModels.filter((model) => model.id.startsWith('openai/')),
  anthropic: commonModels.filter((model) => model.id.startsWith('anthropic/')),
  openrouter: commonModels,
};

const PROVIDER_LABELS = {
  auto: 'Auto',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
} as const;

type AIProvider = keyof typeof PROVIDER_LABELS;

interface ModelSelectorProps {
  className?: string;
  /** Compact mode for the chat header (default). Full mode for settings page. */
  variant?: 'compact' | 'full';
  /** Called when provider or model changes (for parent components that need to react) */
  onModelChange?: (provider: string, modelId: string) => void;
}

export function ModelSelector({ className, variant = 'compact', onModelChange }: ModelSelectorProps) {
  const { data: settings } = useSettings();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  // Local state mirrors settings, updated optimistically.
  // Note: useSettings returns { settings: { ... } } — access via settings?.settings
  const initialSelection = normalizeAISelection(
    settings?.settings?.aiProvider,
    settings?.settings?.aiModel,
  );
  const [provider, setProvider] = useState<AIProvider>(initialSelection.provider);
  const [modelId, setModelId] = useState<string>(initialSelection.modelId);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const selectionRequest = useRef(0);
  const ollamaBaseUrl = settings?.settings?.ollamaBaseUrl ?? 'http://localhost:11434';

  useEffect(() => () => {
    selectionRequest.current += 1;
  }, []);

  // Sync from settings when they load/change
  useEffect(() => {
    const selection = normalizeAISelection(
      settings?.settings?.aiProvider,
      settings?.settings?.aiModel,
    );
    setProvider(selection.provider);
    setModelId(selection.modelId);
  }, [settings?.settings?.aiProvider, settings?.settings?.aiModel]);

  // Discover when the menu opens, including the first switch from a cloud model.
  const isOllamaSelected = provider === 'ollama';
  const discoverOllama = isOllamaSelected || isMenuOpen;
  const { data: ollamaOnline, refetch: refetchOllamaStatus } = useOllamaStatus(
    ollamaBaseUrl,
    discoverOllama,
  );
  const { data: ollamaModels, refetch: refetchOllamaModels } = useOllamaModels(
    ollamaBaseUrl,
    discoverOllama && ollamaOnline === true,
  );

  // Save settings mutation
  const saveSettings = useMutation(
    trpc.settings.save.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() });
      },
    }),
  );

  const handleProviderChange = useCallback(
    async (newProvider: AIProvider) => {
      const request = ++selectionRequest.current;
      if (newProvider === 'ollama') {
        // A fast selection can beat discovery. Refetch works even while the
        // menu-closing render disables the query; keep the current choice until ready.
        const status = await refetchOllamaStatus();
        if (request !== selectionRequest.current) return;
        if (status.data !== true) {
          toast.error('Ollama is offline');
          return;
        }
        const models = await refetchOllamaModels();
        if (request !== selectionRequest.current) return;
        if (models.error) {
          toast.error('Ollama is offline');
          return;
        }
        const firstOllamaModel = models.data?.[0]?.name;
        if (!firstOllamaModel) {
          toast.error('Install an Ollama model before selecting Ollama.');
          return;
        }
        setProvider(newProvider);
        setModelId(firstOllamaModel);
        saveSettings.mutate({ aiProvider: newProvider, aiModel: firstOllamaModel });
        onModelChange?.(newProvider, firstOllamaModel);
        return;
      }

      setProvider(newProvider);
      const newModelId =
        newProvider === 'auto'
          ? ''
          : newProvider === 'openai'
            ? 'openai/gpt-6-luna'
            : DEFAULT_AI_MODEL;
      setModelId(newModelId);
      saveSettings.mutate({ aiProvider: newProvider, aiModel: newModelId });
      onModelChange?.(newProvider, newModelId);
    },
    [refetchOllamaStatus, refetchOllamaModels, onModelChange, saveSettings],
  );

  const handleModelChange = useCallback(
    (newModelId: string) => {
      selectionRequest.current += 1;
      setModelId(newModelId);
      saveSettings.mutate({ aiModel: newModelId });
      onModelChange?.(provider, newModelId);
    },
    [provider, saveSettings, onModelChange],
  );

  // Determine available models for current provider
  const availableModels =
    provider === 'ollama'
      ? (ollamaModels ?? []).map((m) => ({ id: m.name, label: m.name }))
      : CLOUD_MODELS[provider] ?? [];

  // Display label for the current selection
  const currentModelLabel =
    provider === 'auto'
      ? 'Auto'
      : modelId
        ? availableModels.find((m) => m.id === modelId)?.label ?? modelId
        : PROVIDER_LABELS[provider] ?? provider;

  if (variant === 'compact') {
    return (
      <div className={cn('flex items-center gap-1', className)}>
        {/* Combined provider + model selector as a single compact dropdown */}
        <Select
          onOpenChange={setIsMenuOpen}
          value={
            provider === 'auto'
              ? 'auto'
              : `${provider === 'openrouter' ? modelId.split('/')[0] : provider}:${modelId}`
          }
          onValueChange={(value) => {
            if (value === 'auto') {
              void handleProviderChange('auto');
              return;
            }
            const [newProvider, ...rest] = value.split(':');
            const newModel = rest.join(':'); // Model IDs can contain colons (e.g., ollama tags)
            const nextProvider =
              provider === 'openrouter' && newProvider !== 'ollama'
                ? 'openrouter'
                : (newProvider as AIProvider);
            if (nextProvider !== provider) {
              selectionRequest.current += 1;
              setProvider(nextProvider);
              setModelId(newModel);
              saveSettings.mutate({ aiProvider: nextProvider, aiModel: newModel });
              onModelChange?.(nextProvider, newModel);
            } else {
              handleModelChange(newModel);
            }
          }}
        >
          <SelectTrigger className="h-7 w-fit min-w-0 gap-1.5 border-0 bg-transparent px-2 text-xs hover:bg-muted/50">
            <div className="flex items-center gap-1.5">
              {isOllamaSelected ? (
                <>
                  <Bot className="h-3 w-3 shrink-0" />
                  {ollamaOnline === false && (
                    <CircleAlert className="h-3 w-3 shrink-0 text-destructive" />
                  )}
                </>
              ) : provider === 'auto' ? (
                <Cloud className="h-3 w-3 shrink-0" />
              ) : null}
              <span className="truncate max-w-[120px]">{currentModelLabel}</span>
            </div>
          </SelectTrigger>
          <SelectContent align="start" className="max-h-80">
            {/* Auto option */}
            <SelectItem value="auto">
              <div className="flex items-center gap-2">
                <Cloud className="h-3.5 w-3.5" />
                <span>Auto (server default)</span>
              </div>
            </SelectItem>

            {/* Cloud providers with their models */}
            {Object.entries(CLOUD_MODELS).filter(([key]) => key !== 'openrouter').map(([provKey, models]) => (
              <SelectGroup key={provKey}>
                <SelectLabel className="text-xs text-muted-foreground">
                  {PROVIDER_LABELS[provKey as AIProvider]}
                </SelectLabel>
                {models.map((m) => (
                  <SelectItem key={`${provKey}:${m.id}`} value={`${provKey}:${m.id}`}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}

            {/* Ollama section */}
            <SelectGroup>
              <SelectLabel className="text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <Bot className="h-3 w-3" />
                  Ollama (local)
                  {ollamaOnline === true && (
                    <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                  )}
                  {ollamaOnline === false && (
                    <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                  )}
                </div>
              </SelectLabel>
              {ollamaOnline === true && ollamaModels && ollamaModels.length > 0 ? (
                ollamaModels.map((m) => (
                  <SelectItem key={`ollama:${m.name}`} value={`ollama:${m.name}`}>
                    <div className="flex items-center gap-2">
                      <Bot className="h-3 w-3 shrink-0 text-muted-foreground" />
                      {m.name}
                    </div>
                  </SelectItem>
                ))
              ) : ollamaOnline === true ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  No models installed. Go to Settings &gt; AI to pull models.
                </div>
              ) : (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  Ollama offline. Start with: <code className="font-mono">ollama serve</code>
                </div>
              )}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
    );
  }

  // Full variant for settings page — two separate dropdowns
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {/* Provider selector */}
      <div className="space-y-1.5">
        <label id="ai-provider-label" className="text-sm font-medium">
          AI Provider
        </label>
        <Select
          value={provider}
          onOpenChange={setIsMenuOpen}
          onValueChange={(value) => void handleProviderChange(value as AIProvider)}
        >
          <SelectTrigger
            id="ai-provider-select"
            aria-labelledby="ai-provider-label ai-provider-select"
            className="w-full"
          >
            <SelectValue placeholder="Select provider" />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(PROVIDER_LABELS).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                <div className="flex items-center gap-2">
                  {key === 'ollama' && <Bot className="h-3.5 w-3.5" />}
                  {key === 'auto' && <Cloud className="h-3.5 w-3.5" />}
                  <span>{label}</span>
                  {key === 'ollama' && ollamaOnline === true && (
                    <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                  )}
                  {key === 'ollama' && ollamaOnline === false && (
                    <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                  )}
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Model selector — hidden for 'auto' */}
      {provider !== 'auto' && (
        <div className="space-y-1.5">
          <label id="ai-model-label" className="text-sm font-medium">
            Model
          </label>
          <Select value={modelId} onValueChange={handleModelChange}>
            <SelectTrigger
              id="ai-model-select"
              aria-labelledby="ai-model-label ai-model-select"
              className="w-full"
            >
              <SelectValue placeholder="Select model" />
            </SelectTrigger>
            <SelectContent>
              {availableModels.length > 0 ? (
                availableModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.label}
                  </SelectItem>
                ))
              ) : isOllamaSelected && ollamaOnline === false ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  Ollama is offline
                </div>
              ) : (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">No models available</div>
              )}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}
