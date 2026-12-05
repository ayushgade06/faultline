import type { Metadata } from "next";
import { Container, PageHeader } from "@/components/ui";
import { DemoLauncher } from "./launcher";

export const metadata: Metadata = { title: "Crash-test a reference agent" };

export default function DemoPage() {
  return (
    <Container className="pb-16">
      <PageHeader
        title="Crash-test a reference agent"
        sub="Runs the standard suite, a fuzz campaign and shrinking against a reference agent on our servers. No setup, no key."
      />
      <DemoLauncher />
    </Container>
  );
}
