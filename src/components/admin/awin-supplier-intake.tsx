"use client";
import { useState } from "react";
import { AwinFeedListPreview } from "@/components/admin/awin-feed-list-preview";
import { AwinFeedPreview } from "@/components/admin/awin-feed-preview";
export function AwinSupplierIntake() {
  const [selection, setSelection] = useState<{advertiserId:string;advertiserName:string}>({advertiserId:"",advertiserName:""});
  return <><AwinFeedListPreview onSelect={setSelection}/><AwinFeedPreview advertiserId={selection.advertiserId} advertiserName={selection.advertiserName}/></>;
}
