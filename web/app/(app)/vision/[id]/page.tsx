"use client";

import { useParams } from "next/navigation";
import { GoalEditor } from "@/components/planning/goal-editor";

export default function GoalPage() {
  const id = useParams<{ id: string }>()?.id ?? "";
  // Another goal is another form: nothing typed in one may carry into the next.
  return <GoalEditor key={id} id={id} />;
}
