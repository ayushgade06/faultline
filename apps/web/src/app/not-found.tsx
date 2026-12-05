import { Container, ButtonLink } from "@/components/ui";

export default function NotFound() {
  return (
    <Container className="py-24">
      <p className="font-mono text-sm text-faint">404</p>
      <h1 className="mt-2 text-xl font-semibold tracking-[-0.02em]">Nothing recorded at this address</h1>
      <p className="mt-2 max-w-[60ch] text-sm text-muted">
        The campaign, counterexample or page you asked for doesn’t exist, or it was removed.
      </p>
      <div className="mt-6"><ButtonLink href="/projects" variant="ghost">Browse campaigns</ButtonLink></div>
    </Container>
  );
}
