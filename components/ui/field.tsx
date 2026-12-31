"use client"

import React from 'react'
import { cn } from '@/lib/utils'

export function Field({ children, className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("space-y-1", className)} {...props}>{children}</div>
}

export function FieldContent({ children, className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1", className)} {...props}>{children}</div>
}

export function FieldDescription({ children, className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-[11px] text-muted-foreground", className)} {...props}>{children}</p>
}

export function FieldError({ children, className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-[11px] text-destructive", className)} {...props}>{children}</p>
}

export function FieldGroup({ children, className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("space-y-2", className)} {...props}>{children}</div>
}

export function FieldLabel({ children, className, ...props }: React.HTMLAttributes<HTMLLabelElement>) {
  return (
    <label className={cn("text-[11px] font-medium text-foreground", className)} {...props}>
      {children}
    </label>
  )
}

export function FieldSeparator({ className, ...props }: React.HTMLAttributes<HTMLHRElement>) {
  return <hr className={cn("my-2 border-border", className)} {...props} />
}

export function FieldSet({ children, className, ...props }: React.FieldsetHTMLAttributes<HTMLFieldSetElement>) {
  return <fieldset className={cn("space-y-2 border rounded-md p-3", className)} {...props}>{children}</fieldset>
}
