import { AppShell, Group, Text } from "@mantine/core";

export default function App() {
  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 72, breakpoint: 0 }}
      aside={{ width: 360, breakpoint: 0, collapsed: { desktop: false, mobile: true } }}
      padding={0}
    >
      <AppShell.Header>
        <Group h="100%" px="sm" justify="space-between">
          <Text fw={700} ff="var(--mantine-font-family-monospace)">agent-collab</Text>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar>{/* Seam A: GlobalRail */}</AppShell.Navbar>
      <AppShell.Main>{/* Seam A: ThreadInboxPane + Seam B: ThreadWorkspace */}</AppShell.Main>
      <AppShell.Aside>{/* Seam C: ContextDrawer */}</AppShell.Aside>
    </AppShell>
  );
}
