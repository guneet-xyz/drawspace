"use client"

import { Check, Monitor, Moon, Sun } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { parseThemePreference } from "@/lib/theme"
import { setThemePreference, useThemePreference } from "@/lib/use-theme"

const OPTIONS = [
  { value: "system", label: "System", hint: "Matches device", icon: Monitor },
  { value: "light", label: "Light", hint: "", icon: Sun },
  { value: "dark", label: "Dark", hint: "", icon: Moon },
] as const

export function ThemeMenu({
  className,
  showLabel = false,
}: {
  className?: string
  showLabel?: boolean
}) {
  const preference = useThemePreference()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size={showLabel ? "sm" : "icon"}
          className={className}
          aria-label="Change theme"
          title="Change theme"
        >
          {/* Chosen in CSS so the server-rendered icon is right straight away. */}
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
          {showLabel && "Theme"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-foreground/75">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-label="Theme"
          value={preference}
          onValueChange={(value) =>
            setThemePreference(parseThemePreference(value))
          }
        >
          {OPTIONS.map(({ value, label, hint, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon />
              {label}
              {hint && (
                <span className="text-xs whitespace-nowrap text-foreground/75">
                  {hint}
                </span>
              )}
              {preference === value && (
                <Check className="ml-auto text-primary" />
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
