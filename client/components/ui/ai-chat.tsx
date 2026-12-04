import * as React from "react";
import { cn } from "cn";

function AiChatContainer({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="ai-chat-container"
      className={cn(
        "relative flex w-full flex-col overflow-hidden rounded-[20px] border",
        className
      )}
      {...props}
    />
  );
}

function AiChatHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="ai-chat-header"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-b",
        className
      )}
      {...props}
    />
  );
}

function AiChatMessages({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="ai-chat-messages"
      className={cn("flex w-full flex-col", className)}
      {...props}
    />
  );
}

function AiChatMessage({
  role,
  className,
  ...props
}: React.ComponentProps<"div"> & { role: "user" | "assistant" }) {
  return (
    <div
      data-slot="ai-chat-message"
      data-role={role}
      className={cn("flex w-full", className)}
      {...props}
    />
  );
}

function AiChatComposer({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="ai-chat-composer"
      className={cn("w-full border-t", className)}
      {...props}
    />
  );
}

export {
  AiChatContainer,
  AiChatHeader,
  AiChatMessages,
  AiChatMessage,
  AiChatComposer,
};
