import type { Metadata } from "next";
import { TerminalPayments } from "@/components/pos/TerminalPayments";

export const metadata: Metadata = { title: "Card / UPI Terminal" };

export default function TerminalPaymentsPage() {
  return <TerminalPayments />;
}
