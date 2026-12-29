"use client";

import { useParams } from "next/navigation";
import { TaskEditor } from "@/components/planning/task-editor";

export default function TaskPage() {
  const id = useParams<{ id: string }>()?.id ?? "";
  // Another task is another form: nothing typed in one may carry into the next.
  return <TaskEditor key={id} id={id} />;
}
