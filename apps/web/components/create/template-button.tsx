import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import React, { useState, useMemo, useDeferredValue, useCallback, useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, Save, Trash2 } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import { useTemplates } from '@/hooks/use-templates';
import type { Outputs } from '@zero/server/trpc';
import { Button } from '@/components/ui/button';
import { TRPCClientError } from '@trpc/client';
import { Input } from '@/components/ui/input';
import { Editor } from '@tiptap/react';
import { toast } from 'sonner';

type EmailTemplate = Outputs['templates']['list']['templates'][number];

type RecipientField = 'to' | 'cc' | 'bcc';

interface TemplateButtonProps {
  editor: Editor | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  subject: string;
  setSubject: (value: string) => void;
  to: string[];
  cc: string[];
  bcc: string[];
  setRecipients: (field: RecipientField, value: string[]) => void;
}

const TemplateButtonComponent: React.FC<TemplateButtonProps> = ({
  editor,
  open,
  onOpenChange,
  subject,
  setSubject,
  to,
  cc,
  bcc,
  setRecipients,
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const templatesQuery = useTemplates();
  const templates = templatesQuery.data?.templates ?? [];
  const insertionPosition = useRef<number | null>(null);
  const restoreEditorFocus = useRef(false);

  const [internalMenuOpen, setInternalMenuOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [search, setSearch] = useState('');

  const menuOpen = open ?? internalMenuOpen;
  useEffect(() => {
    if (!menuOpen) insertionPosition.current = null;
    else if (insertionPosition.current === null && editor && !editor.isDestroyed) {
      insertionPosition.current = editor.state.selection.from;
    }
  }, [menuOpen, editor]);
  const setMenuOpen = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && editor && !editor.isDestroyed) {
        insertionPosition.current = editor.state.selection.from;
      }
      onOpenChange?.(nextOpen);
      if (open === undefined) {
        setInternalMenuOpen(nextOpen);
      }
    },
    [onOpenChange, open, editor],
  );

  const deferredSearch = useDeferredValue(search);

  const filteredTemplates = useMemo(() => {
    if (!deferredSearch.trim()) return templates;
    return templates.filter((t) => t.name.toLowerCase().includes(deferredSearch.toLowerCase()));
  }, [deferredSearch, templates]);

  const templatesById = useMemo(() => {
    return new Map(templates.map((t) => [t.id, t] as const));
  }, [templates]);

  const { mutateAsync: createTemplate } = useMutation(trpc.templates.create.mutationOptions());
  const { mutateAsync: deleteTemplateMutation } = useMutation(
    trpc.templates.delete.mutationOptions(),
  );

  const handleSaveTemplate = async () => {
    if (!editor || editor.isDestroyed || isSaving) return;
    if (!templateName.trim()) {
      toast.error('Please provide a name');
      return;
    }

    setIsSaving(true);
    try {
      const normalizedSubject = subject.trim() ? subject : null;
      await createTemplate({
        name: templateName.trim(),
        body: editor.getHTML(),
        to: to.length ? to : undefined,
        cc: cc.length ? cc : undefined,
        bcc: bcc.length ? bcc : undefined,
        ...(normalizedSubject !== null ? { subject: normalizedSubject } : {}),
      });
      await queryClient.invalidateQueries({
        queryKey: trpc.templates.list.queryKey(),
      });
      toast.success('Template saved');
      setTemplateName('');
      setSaveDialogOpen(false);
    } catch (error) {
      if (error instanceof TRPCClientError) {
        toast.error(error.message);
      } else {
        toast.error('Failed to save template');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleApplyTemplate = useCallback(
    (template: EmailTemplate) => {
      if (!editor || editor.isDestroyed) return false;
      const position = Math.min(
        insertionPosition.current ?? editor.state.selection.from,
        editor.state.doc.content.size,
      );
      try {
        if (template.body && !editor.commands.insertContentAt(position, template.body)) {
          toast.error('Could not insert this template. Your draft is still here.');
          return false;
        }
        if (!subject.trim() && template.subject) setSubject(template.subject);
        if (to.length === 0 && template.to?.length) setRecipients('to', template.to);
        if (cc.length === 0 && template.cc?.length) setRecipients('cc', template.cc);
        if (bcc.length === 0 && template.bcc?.length) setRecipients('bcc', template.bcc);
        restoreEditorFocus.current = true;
        return true;
      } catch {
        toast.error('Could not insert this template. Please try again.');
        return false;
      }
    },
    [editor, subject, to, cc, bcc, setSubject, setRecipients],
  );

  const handleDeleteTemplate = useCallback(
    async (templateId: string) => {
      try {
        await deleteTemplateMutation({ id: templateId });
        await queryClient.invalidateQueries({
          queryKey: trpc.templates.list.queryKey(),
        });
        toast.success('Template deleted');
      } catch (err) {
        if (err instanceof TRPCClientError) {
          toast.error(err.message);
        } else {
          toast.error('Failed to delete template');
        }
      }
    },
    [deleteTemplateMutation, queryClient, trpc.templates.list],
  );

  const handleDeleteButtonClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      setMenuOpen(false);
      const templateId = (e.currentTarget as HTMLButtonElement).dataset.templateId;
      if (!templateId) return;
      const template = templatesById.get(templateId);
      const templateName = template?.name ?? 'this template';
      toast(`Delete template "${templateName}"?`, {
        duration: 10000,
        action: {
          label: 'Delete',
          onClick: () => handleDeleteTemplate(templateId),
        },
        className: 'pointer-events-auto',
        style: {
          pointerEvents: 'auto',
        },
      });
    },
    [templatesById, handleDeleteTemplate, setMenuOpen],
  );

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size={'xs'}
            variant={'secondary'}
            className="bg-background cursor-pointer border transition-colors hover:bg-gray-50 dark:hover:bg-[#404040]"
            disabled={isSaving || !editor}
          >
            Templates
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="z-99999 w-60"
          align="start"
          sideOffset={6}
          onCloseAutoFocus={(event) => {
            if (!restoreEditorFocus.current) return;
            event.preventDefault();
            restoreEditorFocus.current = false;
            if (editor && !editor.isDestroyed) editor.commands.focus();
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              setMenuOpen(false);
              setSaveDialogOpen(true);
            }}
            disabled={isSaving}
          >
            <Save className="mr-2 h-3.5 w-3.5" /> Save current as template
          </DropdownMenuItem>
          {templatesQuery.isLoading && (
            <p role="status" className="text-muted-foreground p-2 text-xs">
              Loading templates…
            </p>
          )}
          {templatesQuery.isError && (
            <div role="alert" className="p-2 text-xs">
              <p>Could not load templates.</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={templatesQuery.isFetching}
                onClick={() => void templatesQuery.refetch()}
              >
                {templatesQuery.isFetching ? 'Retrying…' : 'Retry'}
              </Button>
            </div>
          )}
          {templates.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <FileText className="mr-2 h-3.5 w-3.5" /> Insert template
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="z-99999 w-60">
                <p className="text-muted-foreground p-2 text-xs">
                  Insert text at your cursor. Fill only empty subject and recipient fields.
                </p>
                <div className="border-border bg-background sticky top-0 border-b p-2">
                  <Input
                    placeholder="Search..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="h-8 text-sm"
                    autoFocus
                  />
                </div>
                <div className="max-h-30 overflow-y-auto">
                  {filteredTemplates.map((t) => (
                    <DropdownMenuItem
                      key={t.id}
                      data-template-id={t.id}
                      className="flex items-center justify-between gap-2"
                      onSelect={(event) => {
                        if (handleApplyTemplate(t)) setMenuOpen(false);
                        else event.preventDefault();
                      }}
                    >
                      <span className="flex-1 truncate text-left">{t.name}</span>
                      <button
                        type="button"
                        aria-label={`Delete template ${t.name}`}
                        className="text-muted-foreground hover:text-destructive p-0.5"
                        data-template-id={t.id}
                        onClick={handleDeleteButtonClick}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </DropdownMenuItem>
                  ))}
                  {filteredTemplates.length === 0 && (
                    <div className="text-muted-foreground p-2 text-xs">No templates</div>
                  )}
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent showOverlay className="w-[calc(100%_-_2rem)]">
          <DialogHeader>
            <DialogTitle>Save as Template</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-4">
            <Input
              placeholder="Template name"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
              autoFocus
            />
          </div>
          <DialogFooter className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSaveDialogOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSaveTemplate} disabled={isSaving}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export const TemplateButton = React.memo(TemplateButtonComponent);
