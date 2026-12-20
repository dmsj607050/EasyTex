import { AppShell } from '@/components/layout/AppShell';
import { AccountGate } from '@/components/account/AccountGate';

export default function App() {
  return (
    <AccountGate>
      <AppShell />
    </AccountGate>
  );
}
