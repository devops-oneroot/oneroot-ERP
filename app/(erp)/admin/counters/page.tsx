import type { Metadata } from "next";
import { PosCounters } from "@/components/pos/PosCounters";

export const metadata: Metadata = { title: "POS Counters" };

export default function CountersPage() {
  return <PosCounters />;
}
