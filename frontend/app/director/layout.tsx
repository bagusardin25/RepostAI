import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Director",
};

export default function DirectorLayout({ children }: { children: React.ReactNode }) {
  return children;
}
