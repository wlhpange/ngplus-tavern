import type { Metadata } from "next";
import DesktopApp from "./DesktopApp";

export const metadata: Metadata = { title: "二周目协会" };
export const dynamic = "force-dynamic";

export default function DesktopPage() {
  return <DesktopApp />;
}
