export type NewsSource = { id: string; name: string; topic: string };
export type Headline = { source: string; title: string; url: string; publishedAt: string | null };
export type NewsPage = { sources: NewsSource[]; chosen: string[]; headlines: Headline[]; /** The names of sources that could not be reached. */ failed: string[] };

export type ReadingStatus = "to_read" | "reading" | "done";
export const READING_LABELS: Record<ReadingStatus, string> = { to_read: "To read", reading: "Reading", done: "Finished" };
export type ReadingItem = { id: string; title: string; url: string; status: ReadingStatus; note: string; finishedAt: string | null; createdAt: string; updatedAt: string };

/** "bbc.co.uk", to say where a link goes before it is tapped. */
export function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** People type "example.com"; only what has a scheme is a link. */
export function typedLink(text: string) {
  const link = text.trim();
  return link && !/^[a-z][a-z0-9+.-]*:/i.test(link) ? `https://${link}` : link;
}

/** The sources under each topic, in the order both are given. */
export function byTopic(sources: NewsSource[]) {
  const topics: Array<{ topic: string; sources: NewsSource[] }> = [];
  for (const source of sources) {
    const last = topics.find(({ topic }) => topic === source.topic);
    if (last) last.sources.push(source);
    else topics.push({ topic: source.topic, sources: [source] });
  }
  return topics;
}

/** "Lusaka Times", "Lusaka Times and NASA", "Lusaka Times, NASA and BBC World" */
export function named(names: string[]) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
