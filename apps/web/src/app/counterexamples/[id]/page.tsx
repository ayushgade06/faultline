import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getCounterexample } from "@/db/queries";
import { Container, PageSkeleton } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { CounterexampleView } from "@/components/counterexample-view";

export const metadata: Metadata = { title: "Counterexample" };

export default function Page({ params }: PageProps<"/counterexamples/[id]">) {
  return (
    <Container>
      <Suspense fallback={<PageSkeleton label="Loading counterexample" />}>
        <Body params={params} />
      </Suspense>
    </Container>
  );
}

async function Body({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const id = decodeURIComponent((await params).id);
  let data;
  try {
    data = await getCounterexample(id);
  } catch (e) {
    return <div className="py-10"><ErrorState error={e} retryHref={`/counterexamples/${encodeURIComponent(id)}`} /></div>;
  }
  if (!data) notFound();
  return <CounterexampleView data={data} />;
}
