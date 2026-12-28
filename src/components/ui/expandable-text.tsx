import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

const EXPANDABLE_TEXT_LIMIT = 240;

type ExpandableTextProps = {
  text: string | null | undefined;
  className?: string;
  textClassName?: string;
};

export function ExpandableText({ text, className, textClassName }: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;

  const expandable = text.length > EXPANDABLE_TEXT_LIMIT;

  return (
    <div className={className}>
      <p
        className={cn(
          "whitespace-pre-wrap break-words",
          expandable && !expanded && "line-clamp-4",
          textClassName,
        )}
      >
        {text}
      </p>
      {expandable && (
        <button
          type="button"
          className="mt-1 inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={expanded ? "Collapse full text" : "Expand full text"}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn("h-4 w-4 transition-transform", expanded && "rotate-180")}
          />
        </button>
      )}
    </div>
  );
}
