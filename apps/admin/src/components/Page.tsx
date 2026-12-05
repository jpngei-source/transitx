import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/Icon";

/** The top of every page: a clear title, one line on what the page is for, and its main actions. */
export function PageHead({ title, intro, back, actions }: { title: ReactNode; intro?: ReactNode; back?: { href: string; label: string }; actions?: ReactNode }) {
  return (
    <>
      {back ? <Link href={back.href} className="crumb"><Icon name="back" size={16} />{back.label}</Link> : null}
      <div className="pagehead">
        <div>
          <h1>{title}</h1>
          {intro ? <p>{intro}</p> : null}
        </div>
        {actions ? <div className="row">{actions}</div> : null}
      </div>
    </>
  );
}

/** A friendly empty state inside a card. */
export function Empty({ title, hint }: { title: string; hint?: string }) {
  return <div className="card empty"><strong>{title}</strong>{hint}</div>;
}
