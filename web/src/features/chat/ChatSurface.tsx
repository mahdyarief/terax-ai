import ChatPane from "./ChatPane";

export default function ChatSurface(
  props: Parameters<typeof ChatPane>[0] & { mini?: boolean; expand?(): void },
) {
  return <ChatPane {...props} />;
}