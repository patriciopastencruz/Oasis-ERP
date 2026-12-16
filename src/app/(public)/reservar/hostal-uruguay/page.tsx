import { ReservationPage } from "../_shared/reservation-form";

export const metadata = {
  title: "Reservar | Hostal Oasis Atacama",
  description:
    "Reserva tu habitación en Hostal Oasis Atacama, Calama. Elige fechas, transfiere y sube tu comprobante.",
};

// La disponibilidad y el listado de habitaciones deben leerse en vivo en
// cada visita: sin esto, la Data Cache de Next.js puede congelar la
// respuesta de publicLodgingRooms() (supabase-js usa fetch por debajo) y
// servir un resultado desactualizado aunque la ruta sea dinámica.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const BANK_ACCOUNT = {
  bank: "Banco de Chile",
  accountType: "Cuenta vista",
  accountNumber: "155425344",
  rut: "78.271.136-9",
  holder: "OASIS Atacama SpA",
  email: "oasismodulares@gmail.com",
};

export default function ReservarHostalUruguayPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  return (
    <ReservationPage
      slug="hostal-uruguay"
      bank={BANK_ACCOUNT}
      searchParams={searchParams}
    />
  );
}
