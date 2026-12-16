import { ReservationPage } from "../_shared/reservation-form";

export const metadata = {
  title: "Reservar | Hostal Oasis Modulares",
  description:
    "Reserva tu modular o habitación en Hostal Oasis Modulares, Calama. Elige fechas, transfiere y sube tu comprobante.",
};

// Ver el comentario de ../hostal-uruguay/page.tsx: se lee todo en vivo.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

// Cuenta de Oasis Modulares y Construcción SpA para Hostal Oasis Modulares
// (distinta de la de Campestre). Si cambia, editar solo aquí.
const BANK_ACCOUNT = {
  bank: "Banco BCI / Mach",
  accountType: "Cuenta corriente",
  accountNumber: "70819363",
  rut: "78.271.136-9",
  holder: "Oasis Modulares y Construcción SpA",
  email: "oasismodulares@gmail.com",
};

export default function ReservarHostalModularesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  return (
    <ReservationPage
      slug="hostal-oasis-modulares"
      bank={BANK_ACCOUNT}
      searchParams={searchParams}
    />
  );
}
