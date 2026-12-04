import type { StaticImageData } from "next/image";
import arjunMehtaImg from "@/public/images/clients/client-arjun-mehta.jpg";
import priyaNairImg from "@/public/images/clients/client-priya-nair.jpg";
import rohanDeshmukhImg from "@/public/images/clients/client-rohan-deshmukh.jpg";
import ananyaKulkarniImg from "@/public/images/clients/client-ananya-kulkarni.jpg";
import vikramSinghaniaImg from "@/public/images/clients/client-vikram-singhania.jpg";
import meeraSubramanianImg from "@/public/images/clients/client-meera-subramanian.jpg";

export interface ClientStoryItem {
  id: string;
  name: string;
  role: string;
  quote: string;
  avatar: StaticImageData;
}

export const CLIENT_STORIES: readonly ClientStoryItem[] = [
  {
    id: "arjun-mehta",
    name: "Arjun Mehta",
    role: "Operations Director · Pune",
    quote:
      "Our dispatch and sales teams no longer dig through three folders for contract rates. proxipilot finds the exact clause and builds a verified draft in seconds.",
    avatar: arjunMehtaImg,
  },
  {
    id: "priya-nair",
    name: "Priya Nair",
    role: "Studio Lead · Bengaluru",
    quote:
      "Every client brief and payment schedule lives inside one searchable chat. New coordinators answer turnaround questions confidently on day one.",
    avatar: priyaNairImg,
  },
  {
    id: "rohan-deshmukh",
    name: "Rohan Deshmukh",
    role: "Sales Head · Mumbai",
    quote:
      "When two buyer branches share the same name, proxipilot pauses instead of guessing the wrong GST rate. It keeps every outgoing quote accurate.",
    avatar: rohanDeshmukhImg,
  },
  {
    id: "ananya-kulkarni",
    name: "Ananya Kulkarni",
    role: "Finance Controller · Nashik",
    quote:
      "High-value quote revisions route straight to finance approval whenever totals cross our limit. Nothing gets issued without an audit trail.",
    avatar: ananyaKulkarniImg,
  },
  {
    id: "vikram-singhania",
    name: "Vikram Singhania",
    role: "Supply Lead · Gurugram",
    quote:
      "Repeat buyers get consistent pricing straight from our latest approved spreadsheet, while older offers stay visible only as historical context.",
    avatar: vikramSinghaniaImg,
  },
  {
    id: "meera-subramanian",
    name: "Meera Subramanian",
    role: "Client Success · Chennai",
    quote:
      "Support tickets and billing clarifications used to stall waiting for contract sign-offs. Now every reply cites the exact page and clause automatically.",
    avatar: meeraSubramanianImg,
  },
];
