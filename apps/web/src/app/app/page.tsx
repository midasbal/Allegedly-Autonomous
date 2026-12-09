import type { Metadata } from 'next';
import { Placeholder } from '@/components/Placeholder';

// PLACEHOLDER ROUTE. It must not ship in the final version (listed in the round 1 notes).
export const metadata: Metadata = {
  title: 'App',
  robots: { index: false, follow: false },
};

export default function AppPlaceholder() {
  return (
    <Placeholder
      tag="Route /app"
      title="The app is being built."
      body="The owner console and the counterparty console will live here. Nothing on this page works yet."
    />
  );
}
