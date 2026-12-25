import { redirect } from "next/navigation";

// The Mind became the Director (Claude). Old links keep working.
export default function MindPage() {
  redirect("/director");
}
