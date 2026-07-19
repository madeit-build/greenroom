// shadcn shell skeleton: a CSS-grid replacement for Mantine's <AppShell>.
// This is foundation only — the region slots below are placeholders; the
// parallel re-skin phase fills each one with its re-skinned seam component.
export default function App() {
  return (
    <div className="grid h-screen grid-cols-[72px_1fr_360px] grid-rows-[56px_1fr] bg-background text-foreground">
      <header className="col-span-3 flex items-center justify-between border-b border-border px-4">
        <span className="font-mono text-base font-bold">agent-collab</span>
      </header>

      <nav className="row-start-2 border-r border-border">{/* Seam A′: GlobalRail */}</nav>

      <main className="row-start-2 overflow-hidden">
        {/* Seam A′: ThreadInboxPane + Seam B′: ThreadWorkspace */}
      </main>

      <aside className="row-start-2 border-l border-border">{/* Seam C′: ContextDrawer */}</aside>
    </div>
  );
}
