import { redirect } from "next/navigation";

export default function NewProviderRedirect() {
  redirect("/dashboard/providers");
}
