import { ReservationPage } from "../_shared/reservation-form";

export const metadata = {
  title: "Reservar | Hostal Oasis Campestre",
  description:
    "Reserva tu módulo o habitación en Hostal Oasis Campestre, Calama. Elige fechas, transfiere y sube tu comprobante.",
};

// Ver el comentario de ../hostal-uruguay/page.tsx: se lee todo en vivo.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const BANK_ACCOUNT = {
  bank: "Mercado Pago",
  accountType: "Cuenta vista",
  accountNumber: "1043453936",
  rut: "78.271.136-9",
  holder: "Oasis Modulares y Construcción SpA",
  email: "oasismodulares@gmail.com",
};

export default function ReservarHostalCampestrePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  return (
    <ReservationPage
      slug="hostal-oasis-campestre"
      bank={BANK_ACCOUNT}
      searchParams={searchParams}
    />
  );
}
