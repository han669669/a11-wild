import { Banner, BannerTitle } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

/** What a page shows before its data is there: the failure in words (with retry or sign-in), or that it is loading. */
export function Loading({ error, onRetry, signedOut }: { error: string | undefined; onRetry?: () => void; signedOut?: boolean }) {
  if (error) {
    return (
      <Banner status="error">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BannerTitle>{error}</BannerTitle>
          {signedOut ? (
            <Button asChild size="compact" variant="secondary">
              <a href="/auth/login">Sign in again</a>
            </Button>
          ) : onRetry ? (
            <Button type="button" size="compact" variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      </Banner>
    );
  }
  return (
    <p className="text-body text-muted-foreground" aria-busy="true">
      <span className="t-shimmer">Loading</span>
    </p>
  );
}

/** A link to another site. It opens in a new tab, and the new page gets no handle on this one. */
export function OutLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="t-interactive break-all underline underline-offset-4 hover:text-foreground">
      {children}
    </a>
  );
}
