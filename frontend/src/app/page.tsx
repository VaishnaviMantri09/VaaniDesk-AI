import { BackendStatus } from "@/components/system/backend-status";
import { siteConfig } from "@/lib/site";

export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-16">
      <section className="max-w-2xl space-y-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight sm:text-4xl">
          {siteConfig.name}
        </h1>
        <p className="text-muted-foreground">
          {siteConfig.description} The project scaffold is running; product features arrive in
          upcoming phases.
        </p>
      </section>
      <section className="mt-10 grid gap-4 sm:grid-cols-2">
        <BackendStatus />
      </section>
    </div>
  );
}
