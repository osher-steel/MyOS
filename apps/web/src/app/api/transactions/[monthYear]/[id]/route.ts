import { isMonthYear, type LineEntry, type MonthYear } from "@myos/shared";
import { NextResponse } from "next/server";
import { apiFetch } from "@/lib/api";
import { fromError, invalidMonth } from "@/lib/proxyResponses";

type Params = RouteContext<"/api/transactions/[monthYear]/[id]">;

export async function PATCH(req: Request, { params }: Params) {
  const { monthYear, id } = await params;
  if (!isMonthYear(monthYear)) return invalidMonth();

  const { label, goalId, tags, bookedMonth, business, reimbursesId, skipReimbursementMatch, ownTransfer, stripePayout } =
    (await req.json()) as Pick<LineEntry, "label" | "goalId" | "tags" | "business" | "skipReimbursementMatch"> & {
      bookedMonth?: MonthYear | null;
      reimbursesId?: string | null;
      ownTransfer?: boolean | null;
      stripePayout?: boolean | null;
    };
  try {
    const entry = await apiFetch<LineEntry>(`/line-entries/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ label, goalId, tags, bookedMonth, business, reimbursesId, skipReimbursementMatch, ownTransfer, stripePayout }),
    });
    return NextResponse.json({ data: entry });
  } catch (error) {
    return fromError(error);
  }
}
