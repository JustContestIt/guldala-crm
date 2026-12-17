import { requireOwner } from "@/lib/auth";
import { clientsTemplate } from "@/services/clients";

// «Скачать шаблон»: an empty sheet with the columns the import reads
export async function GET() {
  await requireOwner();
  return new Response(new Uint8Array(clientsTemplate()), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="guldala-clients-template.xlsx"`,
    },
  });
}
