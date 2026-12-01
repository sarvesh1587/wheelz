// App-wide real-time toasts: payment results for customers, booking news for
// vendors, payment alerts for admins. Pages refresh their own data.
import { useEffect } from "react";
import toast from "react-hot-toast";
import { useAuth } from "../../context/AuthContext";
import { useSocketEvent } from "../../hooks/useSocket";
import { getSocket } from "../../services/socket";

export default function LiveUpdates() {
  const { user } = useAuth();
  const uid = user?._id || user?.id;
  const signedIn = Boolean(uid);

  // Open the connection once someone is signed in.
  useEffect(() => {
    if (signedIn) getSocket();
  }, [signedIn]);

  useSocketEvent(
    "booking:updated",
    (b) => {
      const vendor = user?.role === "vendor";
      if (b.reason === "paid") toast.success(vendor ? `Booking ${b.bookingRef} is paid` : `Payment confirmed for ${b.bookingRef}`, { id: `paid-${b._id}` });
      else if (b.reason === "payment_needs_review" && !vendor)
        toast(`We received your payment for ${b.bookingRef}. Our team will contact you about these dates.`, { id: `review-${b._id}`, duration: 8000 });
      else if (b.reason === "created" && vendor) toast(`New booking ${b.bookingRef}`, { id: `new-${b._id}` });
      else if (b.reason === "cancelled") toast(`Booking ${b.bookingRef} was cancelled`, { id: `cancel-${b._id}` });
    },
    signedIn,
  );

  useSocketEvent(
    "payment:failed",
    (p) => toast.error(p.reason || "Payment failed. You can try again from your booking."),
    signedIn,
  );

  useSocketEvent(
    "payment:received",
    (p) => toast.success(`₹${Number(p.amount || 0).toLocaleString("en-IN")} received for ${p.bookingRef}`),
    user?.role === "admin",
  );
  useSocketEvent(
    "booking:flagged",
    (p) => toast.error(`${p.bookingRef}: ${p.reason}`, { duration: 10000 }),
    user?.role === "admin",
  );

  return null;
}
