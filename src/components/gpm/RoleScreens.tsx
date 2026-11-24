import { useState, type ReactNode } from "react";
import {
  CheckCircle2,
  Building2,
  Users,
  ArrowRight,
  ShieldCheck,
  Wallet,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/gpm/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { keys, read, useStored, write } from "@/lib/db";
import { money } from "@/lib/payments";
import type { Property, Reservation, Room } from "@/lib/types";
import type { Sale } from "@/lib/restaurant";

function ownerKey(code: string) {
  return `gilnet_owner_progress_${code}`;
}

export function ChangePasswordOnboarding() {
  const session = useSession();
  const navigate = useNavigate();
  const [oldPassword, setOldPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pin, setPin] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!password || password.length < 8 || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
      toast.error("Password must be 8 characters with 1 uppercase letter and 1 number.");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    if (!/^\d{4}$/.test(pin)) {
      toast.error("PIN must contain exactly 4 digits.");
      return;
    }
    if (!phone.startsWith("+260") || phone.length < 12) {
      toast.error("Enter a valid Zambian phone number beginning with +260.");
      return;
    }
    if (!phoneVerified) {
      toast.error("Verify the phone number with OTP before continuing.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      if (session) {
        write(keys.session, { ...session, temp_password_changed: true, onboarding_step: 1 }, false);
      }
      toast.success("Password and PIN security completed.");
      await navigate({ to: "/onboarding/welcome", replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not complete security setup.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto min-h-screen max-w-lg px-4 py-10">
      <section className="rounded-3xl border bg-card p-6 shadow-sm">
        <ShieldCheck className="h-10 w-10 text-primary" />
        <h1 className="mt-4 text-3xl font-bold">Secure Your Account</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          First login requires a new password and 4-digit PIN.
        </p>
        <div className="mt-6 space-y-4">
          <div>
            <Label htmlFor="old-temp-password">Temporary password</Label>
            <Input
              id="old-temp-password"
              type="password"
              className="mt-1"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="new-password">New password</Label>
            <Input
              id="new-password"
              type="password"
              className="mt-1"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="confirm-password">Confirm password</Label>
            <Input
              id="confirm-password"
              type="password"
              className="mt-1"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="owner-pin">4-digit PIN</Label>
            <Input
              id="owner-pin"
              inputMode="numeric"
              maxLength={4}
              className="mt-1"
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
            />
          </div>
          <div>
            <Label htmlFor="owner-phone">Phone for OTP</Label>
            <Input
              id="owner-phone"
              placeholder="+260..."
              className="mt-1"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
          </div>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => setPhoneVerified(true)}
          >
            {phoneVerified ? "Phone verified" : "Verify phone"}
          </Button>
          <Button
            type="button"
            className="w-full rounded-full"
            disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? "Saving..." : "Continue"}
          </Button>
        </div>
      </section>
    </main>
  );
}

export function WelcomeOnboarding() {
  const navigate = useNavigate();
  const session = useSession();
  return (
    <main className="grid min-h-screen place-items-center px-4">
      <section className="max-w-xl rounded-3xl border bg-card p-8 text-center shadow-sm">
        <ShieldCheck className="mx-auto h-14 w-14 text-primary" />
        <p className="mt-5 text-xs font-semibold uppercase tracking-wider text-primary">
          Progress 1 / 3
        </p>
        <h1 className="mt-3 text-4xl font-bold">
          Welcome, {session?.user_name ?? "Property Owner"} Group!
        </h1>
        <p className="mt-4 text-muted-foreground">
          Set up your first lodge in three steps. You can add two more properties later.
        </p>
        <Button
          className="mt-7 w-full rounded-full"
          onClick={() => void navigate({ to: "/onboarding/step-1" })}
        >
          Start Setup <ArrowRight className="h-4 w-4" />
        </Button>
        <a
          className="mt-4 block text-sm font-semibold text-primary"
          href="https://wa.me/260970000000"
          target="_blank"
          rel="noreferrer"
        >
          Help on WhatsApp
        </a>
      </section>
    </main>
  );
}

export function FirstPropertyOnboarding() {
  const session = useSession();
  const navigate = useNavigate();
  const code = session?.property_code ?? "LUS001";
  const [name, setName] = useState("");
  const [town, setTown] = useState("Ndola");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [roomCount, setRoomCount] = useState("10");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim() || !address.trim() || !phone.startsWith("+260")) {
      toast.error("Complete lodge name, address and Zambian phone number.");
      return;
    }
    const count = Math.max(1, Math.min(500, Number(roomCount) || 10));
    setBusy(true);
    try {
      const propertyCode = `${town.substring(0, 3).toUpperCase()}${String(Date.now()).slice(-3)}`;
      const { data, error } = await supabase.rpc("create_property_with_defaults", {
        property_data: {
          code: propertyCode,
          name: name.trim(),
          address: address.trim(),
          phone: phone.trim(),
          property_type: "Lodge",
          room_count: count,
          plan: "bronze",
        },
      });
      if (error) throw error;
      const created = data as { code?: string } | null;
      if (created?.code) write(keys.property(created.code), created as unknown as Property, false);
      write(ownerKey(code), {
        step1: true,
        propertyCode: created?.code ?? propertyCode,
        town,
        roomCount: count,
      });
      if (session) write(keys.session, { ...session, onboarding_step: 2 }, false);
      toast.success("First property created and sent for approval.");
      await navigate({ to: "/onboarding/step-2" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the property.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <OnboardingLayout title="Add Your First Lodge" step={2}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="lodge-name">Lodge name *</Label>
          <Input
            id="lodge-name"
            className="mt-1"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="lodge-town">Town / City *</Label>
          <select
            id="lodge-town"
            className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={town}
            onChange={(event) => setTown(event.target.value)}
          >
            {["Lusaka", "Ndola", "Kitwe", "Livingstone", "Solwezi", "Other"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="lodge-address">Address *</Label>
          <Input
            id="lodge-address"
            className="mt-1"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="lodge-phone">Phone *</Label>
          <Input
            id="lodge-phone"
            className="mt-1"
            placeholder="+260..."
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="room-count">Number of rooms *</Label>
          <Input
            id="room-count"
            type="number"
            min={1}
            max={500}
            className="mt-1"
            value={roomCount}
            onChange={(event) => setRoomCount(event.target.value)}
          />
        </div>
      </div>
      <Button className="mt-6 w-full rounded-full" disabled={busy} onClick={() => void submit()}>
        {busy ? "Creating..." : "Create Property"}
      </Button>
    </OnboardingLayout>
  );
}

function OnboardingLayout({
  title,
  step,
  children,
}: {
  title: string;
  step: number;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-8">
      <section className="rounded-3xl border bg-card p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Progress {step} / 3
        </p>
        <h1 className="mt-2 text-3xl font-bold">{title}</h1>
        <div className="mt-6">{children}</div>
      </section>
    </main>
  );
}

export function FirstManagerOnboarding() {
  const session = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [pin, setPin] = useState("");

  const submit = async () => {
    if (!name.trim() || !phone.startsWith("+260") || !/^\d{4}$/.test(pin)) {
      toast.error("Manager name, Zambian phone and 4-digit PIN are required.");
      return;
    }
    const code = session?.property_code ?? "LUS001";
    const progress = read<Record<string, unknown>>(ownerKey(code), {});
    write(ownerKey(code), {
      ...progress,
      step2: true,
      manager: { name: name.trim(), phone, email, pin },
    });
    if (session) write(keys.session, { ...session, onboarding_step: 3 }, false);
    toast.success("First manager assigned.");
    await navigate({ to: "/onboarding/step-3" });
  };

  return (
    <OnboardingLayout title="Add Your First Manager" step={2}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="manager-name">Manager name *</Label>
          <Input
            id="manager-name"
            className="mt-1"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="manager-phone">Phone *</Label>
          <Input
            id="manager-phone"
            className="mt-1"
            placeholder="+260..."
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="manager-email">Email</Label>
          <Input
            id="manager-email"
            type="email"
            className="mt-1"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="manager-pin">4-digit PIN *</Label>
          <div className="mt-1 flex gap-2">
            <Input
              id="manager-pin"
              maxLength={4}
              inputMode="numeric"
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => setPin(String(Math.floor(1000 + Math.random() * 9000)))}
            >
              Generate
            </Button>
          </div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button variant="outline" onClick={() => void navigate({ to: "/onboarding/step-3" })}>
          Owner is Manager
        </Button>
        <Button className="ml-auto rounded-full" onClick={() => void submit()}>
          Add Manager
        </Button>
      </div>
    </OnboardingLayout>
  );
}

export function RoomsPricesOnboarding() {
  const session = useSession();
  const navigate = useNavigate();
  const code = session?.property_code ?? "LUS001";
  const progress = read<{ propertyCode?: string; roomCount?: number }>(ownerKey(code), {});
  const propertyCode = progress.propertyCode ?? code;
  const rooms = useStored<Room[]>(keys.rooms(propertyCode), []);
  const [defaultType, setDefaultType] = useState("Executive");
  const [defaultPrice, setDefaultPrice] = useState("850");

  const applyAll = () => {
    const price = Math.max(0, Number(defaultPrice) || 0);
    if (price <= 0) {
      toast.error("Price must be greater than zero.");
      return;
    }
    write(
      keys.rooms(propertyCode),
      rooms.map((room) => ({ ...room, type: defaultType, price })),
    );
    toast.success("Room prices applied.");
  };

  const complete = async () => {
    if (rooms.some((room) => (Number(room.price) || 0) <= 0)) {
      toast.error("Set a price greater than zero for every room.");
      return;
    }
    const p = read<Record<string, unknown>>(ownerKey(code), {});
    write(ownerKey(code), { ...p, step3: true, completed: true });
    if (session)
      write(keys.session, { ...session, onboarding_completed: true, onboarding_step: 3 }, false);
    toast.success("Setup complete. Your lodge is ready.");
    await navigate({
      to: "/my-properties/dashboard",
      search: { onboarding: "success" },
      replace: true,
    });
  };

  return (
    <OnboardingLayout title="Rooms & Prices" step={3}>
      <div className="mb-5 flex flex-wrap gap-2">
        {[
          ["Budget", "350", "Standard"],
          ["Executive", "850", "Executive"],
          ["Guest House", "500", "Standard"],
        ].map(([label, price, type]) => (
          <Button
            key={label}
            variant="outline"
            onClick={() => {
              setDefaultType(type);
              setDefaultPrice(price);
            }}
          >
            {" "}
            {label} K{price}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="bulk-type">Apply type</Label>
          <select
            id="bulk-type"
            className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={defaultType}
            onChange={(event) => setDefaultType(event.target.value)}
          >
            {["Standard", "Deluxe", "Executive", "Suite"].map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="bulk-price">Apply price</Label>
          <Input
            id="bulk-price"
            type="number"
            min={1}
            className="mt-1"
            value={defaultPrice}
            onChange={(event) => setDefaultPrice(event.target.value)}
          />
        </div>
      </div>
      <Button className="mt-3" variant="outline" onClick={applyAll}>
        Apply to all rooms
      </Button>
      <div className="mt-5 max-h-72 overflow-auto rounded-xl border">
        {rooms.map((room) => (
          <div
            key={room.number}
            className="grid grid-cols-[80px_1fr_120px] items-center gap-3 border-b p-3 text-sm last:border-b-0"
          >
            <b>Room {room.number}</b>
            <select
              aria-label={`Type for room ${room.number}`}
              className="h-9 rounded-md border bg-background px-2"
              value={room.type}
              onChange={(event) =>
                write(
                  keys.rooms(propertyCode),
                  rooms.map((item) =>
                    item.number === room.number ? { ...item, type: event.target.value } : item,
                  ),
                )
              }
            >
              {["Standard", "Deluxe", "Executive", "Suite"].map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
            <Input
              aria-label={`Price for room ${room.number}`}
              type="number"
              min={1}
              value={room.price ?? 0}
              onChange={(event) =>
                write(
                  keys.rooms(propertyCode),
                  rooms.map((item) =>
                    item.number === room.number
                      ? { ...item, price: Number(event.target.value) || 0 }
                      : item,
                  ),
                )
              }
            />
          </div>
        ))}
      </div>
      <Button className="mt-6 w-full rounded-full" onClick={() => void complete()}>
        Complete Setup
      </Button>
    </OnboardingLayout>
  );
}
