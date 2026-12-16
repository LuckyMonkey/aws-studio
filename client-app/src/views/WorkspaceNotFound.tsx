import { Link, useLocation } from "@tanstack/react-router";
import { buttonClasses } from "../ui/Button";
import { Notice } from "../ui/Surface";
import { PageToolbar, pageBodyClasses, pageTitleClasses } from "./DocumentUI";
import { workspaceDestinations } from "./NavigationStrip";

export function WorkspaceNotFound() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const section = pathname.split("/")[1];
  const nearest = workspaceDestinations.find(({ to }) => to.split("/")[1] === section);
  const choices = nearest ? [nearest] : workspaceDestinations;
  const linkClassName = buttonClasses({ variant: "quiet" });

  return (
    <>
      <PageToolbar appearance="plain">
        <h1 className={pageTitleClasses}>Page not found</h1>
      </PageToolbar>
      <div className={pageBodyClasses}>
        <Notice tone="neutral">Studio couldn’t find a page at <code>{pathname}</code>.</Notice>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to="/" search={{}} className={linkClassName}>Map</Link>
          {choices.map(({ name, to }) => (
            <Link key={to} to={to} search={{}} className={linkClassName}>{name}</Link>
          ))}
        </div>
      </div>
    </>
  );
}
