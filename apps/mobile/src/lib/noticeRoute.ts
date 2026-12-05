import { router } from "expo-router";
import type { NoticeData, Strings } from "../i18n/en";

export type NoticeKind = keyof Strings["inbox"]["kinds"];
export type Notice = {
  id: string; kind: NoticeKind; booking_id: string | null; journey_id: string | null; ride_id: string | null;
  data: NoticeData; read_at: string | null; created_at: string;
};

/** Opens the screen a notification is about. Used by the Inbox and when a push alert is tapped. */
export function openNotice(n: Notice) {
  if (n.kind === "road_help_requested" || n.kind === "road_help_matched") {
    router.push("/road-help/requests");
  } else if (n.kind === "road_help_offered") {
    router.push("/road-help/ask");
  } else if (n.kind === "wallet_credited" || n.kind === "fee_refunded" || n.kind === "topup_rejected") {
    router.push("/wallet");
  } else if ((n.kind === "transit_booked" || n.kind === "transit_booking_cancelled") && n.data.departure_id) {
    router.push({ pathname: "/drive/transit/departure/[id]", params: { id: n.data.departure_id } });
  } else if (n.kind === "transit_cancelled" && n.data.transit_booking_id) {
    router.push({ pathname: "/transit/ticket/[id]", params: { id: n.data.transit_booking_id } });
  } else if (n.kind === "cargo_message" && n.data.cargo_quote_id) {
    router.push({ pathname: "/quote-chat/[quote]", params: { quote: n.data.cargo_quote_id, kind: "cargo",
      name: (n.data.to === "provider" ? n.data.owner_name : n.data.provider_name) ?? "" } });
  } else if (n.kind === "cargo_requested" || (n.kind === "cargo_countered" && n.data.to === "provider")) {
    router.push("/drive/cargo");
  } else if (n.kind.startsWith("cargo_") && n.data.cargo_job_id) {
    router.push({ pathname: "/cargo/job/[id]", params: { id: n.data.cargo_job_id } });
  } else if (n.kind.startsWith("cargo_") && n.data.cargo_request_id) {
    router.push({ pathname: "/cargo/[id]", params: { id: n.data.cargo_request_id } });
  } else if (n.kind === "account_warning" || n.kind === "account_restricted" || n.kind === "account_case_closed" || n.kind === "appeal_decided") {
    router.push("/standing");
  } else if (n.kind === "quote_message" && n.data.quote_id) {
    router.push({ pathname: "/quote-chat/[quote]", params: { quote: n.data.quote_id,
      name: (n.data.to === "driver" ? n.data.passenger_name : n.data.driver_name) ?? "" } });
  } else if (n.kind === "quote_agreed" && n.ride_id) {
    router.push({ pathname: "/ride/[id]", params: { id: n.ride_id } });
  } else if (n.kind === "quote_requested" || (n.data.to === "driver" && (n.kind === "quote_countered"))) {
    router.push("/drive/online");
  } else if ((n.kind === "quote_received" || n.kind === "quote_countered") && n.data.request_id) {
    router.push({ pathname: "/quotes/[id]", params: { id: n.data.request_id } });
  } else if (n.kind === "ride_requested") {
    router.push("/drive/online");
  } else if (n.kind === "ride_completed" && n.ride_id) {
    router.push({ pathname: "/rate/[booking]", params: { booking: n.ride_id, ride: "1", name: n.data.driver_name ?? "" } });
  } else if (n.ride_id) {
    router.push({ pathname: "/ride/[id]", params: { id: n.ride_id } });
  } else if (n.kind === "new_message" && n.booking_id) {
    router.push({ pathname: "/chat/[booking]", params: { booking: n.booking_id } });
  } else if (n.kind === "trip_completed") {
    if (n.data.to === "passenger" && n.booking_id) {
      router.push({ pathname: "/rate/[booking]", params: { booking: n.booking_id, name: n.data.driver_name ?? "" } });
    } else router.push("/trips");
  } else if (n.kind === "sos_raised") {
    // Handled by the safety team in the admin site.
  } else if (n.journey_id) {
    router.push(n.data.to === "driver"
      ? { pathname: "/drive/journey/[id]", params: { id: n.journey_id } }
      : { pathname: "/travel/ride/[id]", params: { id: n.journey_id } });
  }
}
