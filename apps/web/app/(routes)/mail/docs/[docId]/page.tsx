/**
 * Doc editor page: Affine-inspired two-column layout.
 * Left: DocTree for navigation.
 * Right: Full-page title + rich text editor with auto-save.
 *
 * prosemirror.css must be imported here so the Tiptap/Novel editor renders
 * with proper rich-text styling (headings, lists, code blocks, etc.).
 */
// Editor CSS: must be imported at page level since the Editor component
// doesn't self-import it (it's shared with the compose flow).
import '@/components/create/prosemirror.css';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate, Link, redirect } from 'react-router';
import { useRef, useCallback, useState, useEffect } from 'react';
import { useDocAutosave } from '@/hooks/use-doc-autosave';
import { DocLayout } from '@/components/docs/doc-layout';
import { Editor as TiptapEditor } from '@tiptap/react';
import { useTRPC } from '@/providers/query-provider';
import type { Outputs } from '@zero/server/trpc';
import Editor from '@/components/create/editor';
import { Button } from '@/components/ui/button';
import { authProxy } from '@/lib/auth-proxy';
import type { Route } from './+types/page';
import type { JSONContent } from 'novel';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';

// Auth guard: redirect to login if no session
export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const session = await authProxy.api.getSession({ headers: request.headers });
  if (!session) throw redirect('/login');
  return {};
}

export default function DocEditorPage() {
  const { docId } = useParams<{ docId: string }>();
  return <DocumentPage key={docId} docId={docId!} />;
}

function DocumentPage({ docId }: { docId: string }) {
  const trpc = useTRPC();
  const { data, isLoading, isError, refetch, isFetching } = useQuery(
    trpc.docs.get.queryOptions({ id: docId }),
  );
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!isFetching) setReady(true);
  }, [isFetching]);
  return (
    <DocLayout docId={docId}>
      {isLoading || !ready ? (
        <div className="space-y-4 p-6" role="status" aria-label="Loading page">
          <div className="bg-muted h-10 w-2/3 animate-pulse rounded-lg" />
          <div className="bg-muted h-4 w-full animate-pulse rounded" />
          <div className="bg-muted h-4 w-4/5 animate-pulse rounded" />
        </div>
      ) : !data?.doc ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
          <p role="alert">{isError ? 'Could not load this page.' : 'Page not found'}</p>
          {isError && (
            <Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
              Retry
            </Button>
          )}
          <Link to="/mail/docs" className="text-muted-foreground text-sm underline">
            Back to Docs
          </Link>
        </div>
      ) : (
        <DocumentEditor doc={data.doc} />
      )}
    </DocLayout>
  );
}

function DocumentEditor({ doc }: { doc: NonNullable<Outputs['docs']['get']['doc']> }) {
  const navigate = useNavigate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(doc.title);
  // The shared editor treats changed initialValue as a request to replace its content.
  const initialContent = useRef(doc.content as JSONContent | undefined).current;
  const editorRef = useRef<TiptapEditor | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const titleRef = useRef(doc.title);
  const lastBody = useRef('');
  const { status, schedule, flush } = useDocAutosave(doc.id);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  useEffect(() => {
    editorRef.current?.setEditable(editorReady && !deleting);
  }, [editorReady, deleting]);

  const queueSnapshot = useCallback(() => {
    if (deletingRef.current) return;
    const editor = editorRef.current;
    schedule({
      title: titleRef.current.trim() || 'Untitled',
      ...(editor && !editor.isDestroyed
        ? { content: editor.getJSON(), contentText: editor.getText() }
        : {}),
    });
  }, [schedule]);
  const onBodyChange = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed) return;
    const body = JSON.stringify(editor.getJSON());
    if (body === lastBody.current) return;
    lastBody.current = body;
    queueSnapshot();
  }, [queueSnapshot]);
  const onEditorReady = useCallback(
    (editor: TiptapEditor) => {
      // Seed once before enabling input. The shared initialValue effect resets asynchronously.
      if (initialContent) editor.commands.setContent(initialContent);
      editorRef.current = editor;
      lastBody.current = JSON.stringify(editor.getJSON());
      setEditorReady(true);
    },
    [initialContent],
  );

  const deleteDoc = useMutation({
    ...trpc.docs.delete.mutationOptions(),
    onSuccess: () => {
      queryClient.removeQueries(trpc.docs.get.queryFilter({ id: doc.id }));
      void queryClient.invalidateQueries(trpc.docs.list.queryFilter());
      void queryClient.invalidateQueries(trpc.docs.search.queryFilter());
      toast.success('Page deleted');
      void navigate('/mail/docs');
    },
    onError: () => toast.error('Could not delete page.'),
  });
  const handleDelete = async () => {
    deletingRef.current = true;
    setDeleting(true);
    try {
      // Drain earlier writes before Delete so teardown cannot restore deleted content.
      if (!(await flush())) return;
      await deleteDoc.mutateAsync({ id: doc.id });
    } catch {
      // The mutation shows the error and keeps the page open.
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <div
        className="flex shrink-0 items-center justify-end gap-2 border-b px-4 py-2"
        data-doc-page-title
      >
        <span role="status" aria-live="polite" className="text-muted-foreground text-xs">
          {status === 'error' ? 'Changes not saved' : status === 'saving' ? 'Saving...' : 'Saved'}
        </span>
        {status === 'error' && (
          <Button variant="outline" size="sm" onClick={() => void flush()}>
            Retry save
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          data-doc-page-title
          className="mx-auto flex max-w-4xl items-start gap-2 px-4 pb-0 pt-6 sm:px-8 sm:pt-10"
        >
          <input
            type="text"
            value={title}
            disabled={deleting}
            placeholder="Untitled"
            aria-label="Document title"
            className="text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-w-0 flex-1 rounded-md bg-transparent text-2xl font-bold tracking-tight outline-none focus-visible:ring-1 sm:text-4xl"
            onChange={(event) => {
              setTitle(event.target.value);
              titleRef.current = event.target.value;
              queueSnapshot();
            }}
            onBlur={() => void flush()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
          <Button
            variant="ghost"
            size="icon"
            disabled={deleting}
            className="text-muted-foreground hover:text-destructive shrink-0"
            onClick={() => setConfirmDeleteOpen(true)}
            aria-label="Delete page"
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
        <div className="mx-auto max-w-4xl px-4 pb-16 sm:px-8">
          <div data-doc-page-title className="bg-border/50 mb-2 mt-4 h-px" />
          <Editor
            onChange={onBodyChange}
            onEditorReady={onEditorReady}
            placeholder="Start writing..."
            hideToolbar={false}
            readOnly={deleting || !editorReady}
          />
        </div>
      </div>
      <Dialog
        open={confirmDeleteOpen}
        onOpenChange={(open) => {
          if (!deleting) setConfirmDeleteOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>Delete page?</DialogTitle>
            <DialogDescription>
              This permanently deletes “{title || 'Untitled'}”. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => setConfirmDeleteOpen(false)}
            >
              Cancel
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? 'Deleting...' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
