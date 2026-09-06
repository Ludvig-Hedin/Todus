/** Document navigation shares the native starred, recent, and nested page views. */
import { ChevronRight, ChevronDown, FileText, Plus, PenLine, Search, Star, X } from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useEffect, useMemo, useState } from 'react';
import type { Outputs } from '@zero/server/trpc';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type Doc = Outputs['docs']['list']['docs'][number];
type Workspace = Outputs['docs']['workspaces']['list']['workspaces'][number];
type DocNode = { doc: Doc; children: DocNode[] };

export interface DocTreeProps {
  selectedDocId?: string;
  onSelectDoc: (docId: string) => void;
}

// Keep source order. Missing parents and cycles must not hide existing pages.
function buildForest(docs: Doc[]): DocNode[] {
  const ids = new Set(docs.map((doc) => doc.id));
  const children = new Map<string, Doc[]>();
  for (const doc of docs) {
    if (!doc.parentId) continue;
    const siblings = children.get(doc.parentId) ?? [];
    siblings.push(doc);
    children.set(doc.parentId, siblings);
  }
  const visited = new Set<string>();
  const visit = (doc: Doc): DocNode[] => {
    if (visited.has(doc.id)) return [];
    visited.add(doc.id);
    return [{ doc, children: (children.get(doc.id) ?? []).flatMap(visit) }];
  };
  const roots = docs.filter((doc) => !doc.parentId || !ids.has(doc.parentId));
  return [...roots, ...docs].flatMap(visit);
}

function LoadError({
  message,
  onRetry,
  isRetrying,
}: {
  message: string;
  onRetry: () => void;
  isRetrying: boolean;
}) {
  return (
    <div role="alert" className="space-y-2 px-3 py-3">
      <p className="text-muted-foreground text-xs">{message}</p>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={isRetrying}>
        {isRetrying ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  );
}

function DocRow({
  doc,
  childNodes = [],
  depth = 0,
  selectedDocId,
  onSelectDoc,
  onToggleStar,
  isStarring,
}: DocTreeProps & {
  doc: Doc;
  childNodes?: DocNode[];
  depth?: number;
  onToggleStar: (doc: Doc) => void;
  isStarring: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div>
      <div
        className={cn(
          'flex min-w-0 items-center gap-0.5 rounded-md',
          selectedDocId === doc.id ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/40',
        )}
        style={{ paddingLeft: Math.min(depth, 6) * 12 }}
      >
        {childNodes.length > 0 ? (
          <button
            type="button"
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${doc.title || 'Untitled'}`}
            aria-expanded={expanded}
            className="text-muted-foreground flex h-8 w-6 shrink-0 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => onSelectDoc(doc.id)}
          aria-current={selectedDocId === doc.id ? 'page' : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 rounded py-2 text-left text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FileText className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {doc.emoji ? `${doc.emoji} ` : ''}{doc.title || 'Untitled'}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onToggleStar(doc)}
          disabled={isStarring}
          aria-label={`${doc.isStarred ? 'Unstar' : 'Star'} ${doc.title || 'Untitled'}`}
          aria-pressed={doc.isStarred}
          className="text-muted-foreground hover:text-foreground flex h-8 w-8 shrink-0 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <Star className={cn('h-3.5 w-3.5', doc.isStarred && 'fill-current text-primary')} />
        </button>
      </div>
      {expanded && childNodes.map((node) => (
        <DocRow
          key={node.doc.id}
          doc={node.doc}
          childNodes={node.children}
          depth={depth + 1}
          selectedDocId={selectedDocId}
          onSelectDoc={onSelectDoc}
          onToggleStar={onToggleStar}
          isStarring={isStarring}
        />
      ))}
    </div>
  );
}

function WorkspaceSection({
  workspace,
  nodes,
  selectedDocId,
  onSelectDoc,
  onCreateDoc,
  isCreating,
  onToggleStar,
  isStarring,
}: DocTreeProps & {
  workspace: Workspace;
  nodes: DocNode[];
  onCreateDoc: (workspaceId: string) => void;
  isCreating: boolean;
  onToggleStar: (doc: Doc) => void;
  isStarring: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <section>
      <div className="flex min-w-0 items-center gap-1 rounded-md px-2 py-1">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="text-muted-foreground flex min-h-8 min-w-0 flex-1 items-center gap-1 rounded text-left focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
          <span className="truncate text-[11px] font-semibold uppercase tracking-wider">
            {workspace.emoji ? `${workspace.emoji} ` : ''}{workspace.name}
          </span>
        </button>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          onClick={() => onCreateDoc(workspace.id)}
          disabled={isCreating}
          aria-label={`New page in ${workspace.name}`}
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>
      {expanded && (
        <div className="space-y-0.5 px-1">
          {nodes.length === 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground w-full justify-start"
              onClick={() => onCreateDoc(workspace.id)}
              disabled={isCreating}
            >
              <Plus className="h-3.5 w-3.5" /> New page
            </Button>
          ) : nodes.map((node) => (
            <DocRow
              key={node.doc.id}
              doc={node.doc}
              childNodes={node.children}
              selectedDocId={selectedDocId}
              onSelectDoc={onSelectDoc}
              onToggleStar={onToggleStar}
              isStarring={isStarring}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function DocTree({ selectedDocId, onSelectDoc }: DocTreeProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const isSearching = debouncedSearch.length >= 2;
  const searchQuery = useQuery({
    ...trpc.docs.search.queryOptions({ query: debouncedSearch }),
    enabled: isSearching && !starredOnly,
  });
  const workspaceQuery = useQuery(trpc.docs.workspaces.list.queryOptions());
  const docsQuery = useQuery(trpc.docs.list.queryOptions());
  const workspaces = workspaceQuery.data?.workspaces;
  const docs = docsQuery.data?.docs;
  const firstWorkspaceId = workspaces?.[0]?.id;

  const { forests, unfiled, recent, starred } = useMemo(() => {
    const groups = new Map<string, Doc[]>();
    const workspaceIds = new Set(workspaces?.map((workspace) => workspace.id));
    const unfiledDocs: Doc[] = [];
    for (const doc of docs ?? []) {
      if (!doc.workspaceId || !workspaceIds.has(doc.workspaceId)) {
        unfiledDocs.push(doc);
        continue;
      }
      const group = groups.get(doc.workspaceId) ?? [];
      group.push(doc);
      groups.set(doc.workspaceId, group);
    }
    const sorted = [...(docs ?? [])].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
    return {
      forests: new Map([...groups].map(([id, pages]) => [id, buildForest(pages)])),
      unfiled: buildForest(unfiledDocs),
      recent: sorted.slice(0, 5),
      starred: sorted.filter((doc) => doc.isStarred),
    };
  }, [docs, workspaces]);

  const createWorkspace = useMutation({
    ...trpc.docs.workspaces.create.mutationOptions(),
    onSuccess: () => queryClient.invalidateQueries(trpc.docs.workspaces.list.queryFilter()),
    onError: () => toast.error('Could not create workspace. Please try again.'),
  });
  const createDoc = useMutation({
    ...trpc.docs.create.mutationOptions(),
    onSuccess: (result) => {
      void queryClient.invalidateQueries(trpc.docs.list.queryFilter());
      onSelectDoc(result.doc.id);
    },
    onError: () => toast.error('Could not create page. Please try again.'),
  });
  const starDoc = useMutation({
    ...trpc.docs.update.mutationOptions(),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries(trpc.docs.list.queryFilter()),
      queryClient.invalidateQueries(trpc.docs.search.queryFilter()),
    ]),
    onError: () => toast.error('Could not update starred page. Please try again.'),
  });
  const onCreateDoc = (workspaceId: string) => createDoc.mutate({ workspaceId, title: 'Untitled' });
  const rowProps = {
    selectedDocId,
    onSelectDoc,
    onToggleStar: (doc: Doc) => starDoc.mutate({ id: doc.id, isStarred: !doc.isStarred }),
    isStarring: starDoc.isPending,
  };
  const searchResults = starredOnly
    ? starred.filter((doc) => {
        const query = debouncedSearch.toLowerCase();
        return doc.title.toLowerCase().includes(query) ||
          (doc.contentText?.toLowerCase().includes(query) ?? false);
      })
    : searchQuery.data?.docs ?? [];
  const loading = workspaceQuery.isLoading || docsQuery.isLoading;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b px-3 py-2.5">
        <span className="text-foreground text-[13px] font-semibold">Docs</span>
        {firstWorkspaceId && (
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={() => onCreateDoc(firstWorkspaceId)}
            disabled={createDoc.isPending}
            aria-label="New page"
          >
            <PenLine className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      <div className="shrink-0 space-y-2 border-b px-2.5 py-2">
        <div className="relative">
          <Search className="text-muted-foreground pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search docs…"
            aria-label="Search docs"
            maxLength={200}
            className="h-9 pl-7 pr-8 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="text-muted-foreground hover:text-foreground absolute right-0 top-0 flex h-9 w-8 items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex gap-1" role="group" aria-label="Filter pages">
          <Button
            variant={starredOnly ? 'ghost' : 'secondary'}
            size="sm"
            className="min-w-0 flex-1 px-2 text-xs"
            aria-pressed={!starredOnly}
            onClick={() => setStarredOnly(false)}
          >
            All pages
          </Button>
          <Button
            variant={starredOnly ? 'secondary' : 'ghost'}
            size="sm"
            className="min-w-0 flex-1 px-2 text-xs"
            aria-pressed={starredOnly}
            onClick={() => setStarredOnly(true)}
          >
            Starred
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto py-1.5">
        {workspaceQuery.isError && (
          <LoadError
            message="Could not load workspaces."
            onRetry={() => void workspaceQuery.refetch()}
            isRetrying={workspaceQuery.isFetching}
          />
        )}
        {docsQuery.isError && (
          <LoadError
            message="Could not load pages."
            onRetry={() => void docsQuery.refetch()}
            isRetrying={docsQuery.isFetching}
          />
        )}
        {isSearching ? (
          !starredOnly && searchQuery.isError ? (
            <LoadError
              message="Could not search pages."
              onRetry={() => void searchQuery.refetch()}
              isRetrying={searchQuery.isFetching}
            />
          ) : (starredOnly ? docsQuery.isLoading : searchQuery.isFetching && !searchQuery.data) ? (
            <Skeleton className="mx-3 h-4 w-3/4 rounded" />
          ) : searchResults.length === 0 ? (
            !(starredOnly && docsQuery.isError) && (
              <p className="text-muted-foreground px-3 py-2 text-xs">No matching pages.</p>
            )
          ) : searchResults.map((doc) => <DocRow key={doc.id} doc={doc} {...rowProps} />)
        ) : loading ? (
          <div className="space-y-2 px-3 py-2">
            <Skeleton className="h-4 w-2/5 rounded" />
            <Skeleton className="h-4 w-3/4 rounded" />
            <Skeleton className="h-4 w-1/2 rounded" />
          </div>
        ) : starredOnly ? (
          starred.length > 0 ? starred.map((doc) => (
            <DocRow key={doc.id} doc={doc} {...rowProps} />
          )) : !docsQuery.isError && (
            <p className="text-muted-foreground px-3 py-2 text-xs">
              Star a page to find it here.
            </p>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <section className="mb-3">
                <h3 className="text-muted-foreground px-3 py-2 text-[11px] font-semibold uppercase tracking-wider">
                  Recent
                </h3>
                {recent.map((doc) => <DocRow key={doc.id} doc={doc} {...rowProps} />)}
              </section>
            )}
            {(docs || !docsQuery.isError) && workspaces?.map((workspace) => (
              <WorkspaceSection
                key={workspace.id}
                workspace={workspace}
                nodes={forests.get(workspace.id) ?? []}
                onCreateDoc={onCreateDoc}
                isCreating={createDoc.isPending}
                {...rowProps}
              />
            ))}
            {unfiled.length > 0 && (
              <section>
                <h3 className="text-muted-foreground px-3 py-2 text-[11px] font-semibold uppercase tracking-wider">
                  Unfiled
                </h3>
                {unfiled.map((node) => (
                  <DocRow key={node.doc.id} doc={node.doc} childNodes={node.children} {...rowProps} />
                ))}
              </section>
            )}
            {!workspaceQuery.isError && !docsQuery.isError && !workspaces?.length && !docs?.length && (
              <p className="text-muted-foreground px-3 py-2 text-xs">
                Create your first page to start a workspace.
              </p>
            )}
            {!workspaceQuery.isError && (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground mx-1 mt-1 text-xs"
                onClick={() => createWorkspace.mutate({ name: 'New Workspace' })}
                disabled={createWorkspace.isPending}
              >
                <Plus className="h-3 w-3" /> Add workspace
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
