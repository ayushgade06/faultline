import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getCampaign } from "@/db/queries";
import { CampaignView } from "@/components/campaign-view";
import { Container, PageSkeleton } from "@/components/ui";
import { ErrorState } from "@/components/error-state";

export const metadata: Metadata = { title: "Campaign" };

export default function Page({ params }: PageProps<"/campaigns/[id]">) {
  return (
    <Container>
      <Suspense fallback={<PageSkeleton label="Loading campaign" />}>
        <Body params={params} />
      </Suspense>
    </Container>
  );
}

async function Body({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  let data;
  try {
    data = await getCampaign(id);
  } catch (e) {
    return <div className="py-10"><ErrorState error={e} retryHref={`/campaigns/${id}`} /></div>;
  }
  if (!data) notFound();
  return <CampaignView initial={data} />;
}
