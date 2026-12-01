import React, { createContext, useState, useContext, useEffect } from "react";
import { authAPI } from "../services/api";
import { refreshSocketAuth } from "../services/socket";

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    checkAuth();
  }, []);
  // Trust the saved session right away so the app never waits on the API
  // (a cold backend can take close to a minute), then refresh it quietly.
  const checkAuth = async () => {
    const token = localStorage.getItem("wheelz_token");
    const savedUser = localStorage.getItem("wheelz_user");

    if (!token || !savedUser) {
      setLoading(false);
      return;
    }

    try {
      setUser(JSON.parse(savedUser));
    } catch (error) {
      console.error("Error parsing user data:", error);
      localStorage.removeItem("wheelz_token");
      localStorage.removeItem("wheelz_user");
      setLoading(false);
      return;
    }
    setLoading(false);

    try {
      const response = await authAPI.getMe();
      if (response.data?.user) {
        setUser(response.data.user);
        localStorage.setItem("wheelz_user", JSON.stringify(response.data.user));
      }
    } catch (err) {
      // An expired token is handled by the API interceptor; otherwise keep
      // the saved user.
    }
  };
  const login = (token, userData) => {
    localStorage.setItem("wheelz_token", token);
    localStorage.setItem("wheelz_user", JSON.stringify(userData));
    setUser(userData);
    refreshSocketAuth();
  };

  const logout = () => {
    localStorage.removeItem("wheelz_token");
    localStorage.removeItem("wheelz_user");
    setUser(null);
    refreshSocketAuth();
  };

  const isAdmin = user?.role === "admin";
  const isVendor = user?.role === "vendor";

  // The wishlist can hold ids (after a toggle) or whole vehicles (from /auth/me,
  // which populates it); compare by id either way.
  const wishlistIds = (user?.wishlist || []).map((w) => String(w?._id || w));

  const isInWishlist = (vehicleId) => wishlistIds.includes(String(vehicleId));

  const toggleWishlist = (vehicleId) => {
    if (!user) return;
    const id = String(vehicleId);
    const updatedWishlist = wishlistIds.includes(id)
      ? wishlistIds.filter((w) => w !== id)
      : [...wishlistIds, id];

    const updatedUser = { ...user, wishlist: updatedWishlist };
    setUser(updatedUser);
    localStorage.setItem("wheelz_user", JSON.stringify(updatedUser));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated: !!user,
        isAdmin,
        isVendor,
        isInWishlist,
        toggleWishlist,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
