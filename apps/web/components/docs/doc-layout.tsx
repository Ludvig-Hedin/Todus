import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { DocTree } from '@/components/docs/doc-tree';
import { useIsMobile } from '@/hooks/use-mobile';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useNavigate } from 'react-router';
import { Files, X } from 'lucide-react';

// Keep one page tree mounted. Phones open it on demand to leave room for writing.
export function DocLayout({ docId, children }: { docId?: string; children: ReactNode }) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const tree = (
    <DocTree
      selectedDocId={docId}
      onSelectDoc={(id) => {
        setOpen(false);
        void navigate(`/mail/docs/${id}`);
      }}
    />
  );

  return (
    <div className="bg-background flex h-full min-h-0 min-w-0 flex-col">
      {isMobile ? (
        <>
          <div data-doc-sidebar className="shrink-0 border-b px-4 py-2">
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger asChild>
                <Button variant="outline" size="sm" className="gap-2">
                  <Files className="size-4" />
                  Browse pages
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="flex w-[min(90vw,22rem)] flex-col gap-0 p-0">
                <div className="flex items-center justify-between border-b px-4 py-2">
                  <SheetTitle className="text-sm">Pages</SheetTitle>
                  <SheetClose asChild>
                    <Button variant="ghost" size="icon" aria-label="Close pages">
                      <X className="size-4" />
                    </Button>
                  </SheetClose>
                </div>
                <SheetDescription className="sr-only">Choose a workspace or page.</SheetDescription>
                <div className="min-h-0 flex-1">{tree}</div>
              </SheetContent>
            </Sheet>
          </div>
        </>
      ) : null}
      <ResizablePanelGroup key="doc-panels" direction="horizontal" className="min-h-0 flex-1">
        <ResizablePanel
          key="tree"
          id="doc-tree"
          order={1}
          defaultSize={24}
          minSize={20}
          maxSize={35}
          className="hidden md:block"
        >
          <div data-doc-sidebar className="h-full border-r">
            {!isMobile && tree}
          </div>
        </ResizablePanel>
        <ResizableHandle key="handle" withHandle className="hidden md:flex" />
        <ResizablePanel
          key="content"
          id="doc-content"
          order={2}
          minSize={40}
          className="flex min-h-0 min-w-0 flex-col"
        >
          {children}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
