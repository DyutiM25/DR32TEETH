import { useAuth } from "../../context/AuthContext";

// Shows a message instead of doctor pages until an admin approves the account.
// This is only for clarity: the server is what blocks access.
const PendingDoctorNotice = ({ children }) => {
  const { user, loading } = useAuth();

  if (loading) return null;

  if (user?.role === "doctor" && !user.isApproved) {
    return (
      <p className="text-center text-gray-600 py-16">
        Your doctor account is waiting for admin approval.
      </p>
    );
  }

  return children;
};

export default PendingDoctorNotice;
