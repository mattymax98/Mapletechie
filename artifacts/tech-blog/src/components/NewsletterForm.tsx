import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSubscribeNewsletter } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";

export function NewsletterForm({ source }: { source: "article" | "footer" }) {
  const [email, setEmail] = useState("");
  const { toast } = useToast();
  const submit = useSubscribeNewsletter();

  const handleSubscribe = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast({ title: "Enter a valid email", variant: "destructive" });
      return;
    }
    submit.mutate(
      { data: { email: trimmed, source } },
      {
        onSuccess: (res) => {
          toast({
            title: "Almost there",
            description: res?.message || "Check your inbox to confirm your subscription.",
          });
          setEmail("");
        },
        onError: () => {
          toast({
            title: "Something went wrong",
            description: "Please try again in a moment.",
            variant: "destructive",
          });
        },
      },
    );
  };

  return (
    <form className="flex gap-2" onSubmit={handleSubscribe}>
      <Input
        type="email"
        autoComplete="email"
        aria-label="Email address"
        placeholder="Your email"
        className="rounded-none bg-background"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
        data-testid={source === "footer" ? "input-newsletter-email" : "input-article-email"}
      />
      <Button
        type="submit"
        className="rounded-none font-bold uppercase tracking-wider"
        disabled={submit.isPending}
        data-testid={source === "footer" ? "button-newsletter-join" : "button-article-join"}
      >
        {submit.isPending ? "…" : source === "article" ? "Subscribe free" : "Join"}
      </Button>
    </form>
  );
}
