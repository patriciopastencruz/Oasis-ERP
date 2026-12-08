import { redirect } from "next/navigation";
import { getSessionContext } from "@/modules/platform/auth/application/session";
export default async function Home() {
  const ctx = await getSessionContext();
  if (!ctx) redirect("/login");
  // Personal operativo sin acceso al ERP (aseo) entra directo al portal.
  if (
    ctx.permissions.has("lodging.housekeeping.view") &&
    !ctx.permissions.has("lodging.reservations.view")
  )
    redirect("/ops");
  redirect(
    ctx.permissions.has("reports.executive_dashboard.view")
      ? "/inicio"
      : ctx.permissions.has("administration.approvals.view")
        ? "/admin/approvals"
        : ctx.role?.key === "production_operator"
          ? "/produccion"
        : ctx.role?.key === "driver"
          ? "/finance/distribution/driver"
          : ctx.permissions.has("finance.distribution.view")
            ? "/finance/distribution"
            : ctx.permissions.has("finance.payment_requests.create") ||
                ctx.permissions.has("finance.payment_requests.view_own")
              ? "/finance/payment-control"
              : ctx.permissions.has("inventory.supply.consolidate") ||
                  ctx.permissions.has("inventory.supply.request") ||
                  ctx.permissions.has("inventory.supply.buy")
                ? "/supply"
              : ctx.permissions.has("inventory.materials.view")
                ? "/inventory"
                : ctx.permissions.has("lodging.reservations.view")
                  ? "/lodging"
                  : "/no-access",
  );
}
