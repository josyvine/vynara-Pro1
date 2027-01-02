package com.vineyard.vynaraPro.app.ui.help

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.MailOutline
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vineyard.vynaraPro.app.R
import com.vineyard.vynaraPro.app.ui.theme.VynaraAccent
import com.vineyard.vynaraPro.app.ui.theme.VynaraAccentIndigo
import com.vineyard.vynaraPro.app.ui.theme.VynaraAccentTeal
import com.vineyard.vynaraPro.app.ui.theme.VynaraBg
import com.vineyard.vynaraPro.app.ui.theme.VynaraCard
import com.vineyard.vynaraPro.app.ui.theme.VynaraCardBorder
import com.vineyard.vynaraPro.app.ui.theme.VynaraElevated
import com.vineyard.vynaraPro.app.ui.theme.VynaraErr
import com.vineyard.vynaraPro.app.ui.theme.VynaraOk
import com.vineyard.vynaraPro.app.ui.theme.VynaraText
import com.vineyard.vynaraPro.app.ui.theme.VynaraTextDim
import com.vineyard.vynaraPro.app.ui.theme.VynaraTextMuted
import kotlinx.coroutines.launch

enum class HelpRoute {
    HUB,
    GUIDE,
    CONTACT
}

@Composable
fun VynaraHelpOverlay(
    onSwitchToWebTab: (String) -> Unit,
    onClose: () -> Unit
) {
    var route by remember { mutableStateOf(HelpRoute.HUB) }

    BackHandler {
        if (route == HelpRoute.HUB) {
            onClose()
        } else {
            route = HelpRoute.HUB
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(VynaraBg)
    ) {
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            when (route) {
                HelpRoute.HUB -> HelpHubScreen(
                    onOpenGuide = { route = HelpRoute.GUIDE },
                    onOpenContact = { route = HelpRoute.CONTACT }
                )
                HelpRoute.GUIDE -> HelpGuideScreen(
                    onBack = { route = HelpRoute.HUB }
                )
                HelpRoute.CONTACT -> ContactUsScreen(
                    onBack = { route = HelpRoute.HUB }
                )
            }
        }

        if (route != HelpRoute.CONTACT) {
            HelpBottomNavBar(
                onSelectWebTab = { tab ->
                    onSwitchToWebTab(tab)
                },
                onSelectHelp = {
                    route = HelpRoute.HUB
                }
            )
        }
    }
}

@Composable
private fun HelpHubScreen(
    onOpenGuide: () -> Unit,
    onOpenContact: () -> Unit
) {
    Column(modifier = Modifier.fillMaxSize()) {
        // Obsidian header matching main studio topbar
        Surface(
            color = VynaraBg.copy(alpha = 0.96f),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.statusBars)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(
                                Brush.linearGradient(
                                    listOf(VynaraAccent, VynaraAccentIndigo)
                                )
                            ),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.ViewInAr,
                            contentDescription = "Vynara Pro logo",
                            tint = Color.White,
                            modifier = Modifier.size(17.dp)
                        )
                    }
                    Text(
                        text = "Vynara Pro",
                        style = MaterialTheme.typography.titleMedium.copy(
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.3.sp
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                HorizontalDivider(color = VynaraCardBorder, thickness = 1.dp)
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 14.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 600.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                // 1. Help Guide Card
                Surface(
                    color = VynaraElevated,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, VynaraCardBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .clickable(onClick = onOpenGuide)
                        .testTag("help_guide_card")
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(VynaraAccentTeal.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.HelpOutline,
                                contentDescription = "Help Guide",
                                tint = VynaraAccentTeal,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Help",
                                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                            )
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = "Step-by-step A-Z usage guide & features",
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        Icon(
                            imageVector = Icons.Outlined.ChevronRight,
                            contentDescription = "Open Help Guide",
                            tint = VynaraTextMuted,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }

                // 2. About Vynara Pro Card
                Surface(
                    color = VynaraElevated,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, VynaraCardBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.Info,
                                contentDescription = "About",
                                tint = VynaraAccentTeal,
                                modifier = Modifier.size(19.dp)
                            )
                            Text(
                                text = stringResource(R.string.about_title),
                                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                            )
                        }

                        Text(
                            text = stringResource(R.string.about_version),
                            style = MaterialTheme.typography.bodyMedium.copy(
                                color = VynaraText,
                                fontWeight = FontWeight.Medium
                            )
                        )

                        Text(
                            text = stringResource(R.string.about_description),
                            style = MaterialTheme.typography.bodySmall.copy(lineHeight = 18.sp)
                        )

                        HorizontalDivider(color = VynaraCardBorder, thickness = 1.dp)

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                text = stringResource(R.string.developer_label),
                                style = MaterialTheme.typography.bodySmall
                            )
                            Surface(
                                color = VynaraAccentTeal.copy(alpha = 0.14f),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, VynaraAccentTeal.copy(alpha = 0.35f))
                            ) {
                                Text(
                                    text = stringResource(R.string.developer_name),
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        color = VynaraAccentTeal,
                                        fontWeight = FontWeight.Bold
                                    ),
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                                )
                            }
                        }
                    }
                }

                // 3. Support & Feedback Card with Contact Us
                Surface(
                    color = VynaraElevated,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, VynaraCardBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = "Support & Feedback",
                            style = MaterialTheme.typography.labelMedium.copy(
                                color = VynaraAccentTeal,
                                fontWeight = FontWeight.SemiBold
                            ),
                            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)
                        )

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(onClick = onOpenContact)
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .testTag("contact_us_button"),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(40.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(VynaraCard),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    imageVector = Icons.Outlined.Email,
                                    contentDescription = "Contact Us",
                                    tint = VynaraTextMuted,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "Contact Us",
                                    style = MaterialTheme.typography.titleMedium
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = "Send a message, feedback, or bug report",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Icon(
                                imageVector = Icons.Outlined.ChevronRight,
                                contentDescription = "Open Contact Us",
                                tint = VynaraTextMuted,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HelpGuideScreen(
    onBack: () -> Unit
) {
    val expandedMap = remember {
        mutableStateMapOf<String, Boolean>().apply {
            put("a", true)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        TopSubBar(
            title = stringResource(R.string.help_title),
            onBack = onBack
        )

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            item {
                Spacer(modifier = Modifier.height(4.dp))
                Surface(
                    color = VynaraElevated,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, VynaraCardBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .widthIn(max = 600.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(RoundedCornerShape(11.dp))
                                .background(VynaraAccentTeal.copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Outlined.HelpOutline,
                                contentDescription = null,
                                tint = VynaraAccentTeal,
                                modifier = Modifier.size(21.dp)
                            )
                        }
                        Column {
                            Text(
                                text = stringResource(R.string.help_title),
                                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                            )
                            Text(
                                text = stringResource(R.string.help_subtitle),
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }
                }
            }

            items(vynaraHelpSections, key = { it.id }) { section ->
                val isExpanded = expandedMap[section.id] == true
                Surface(
                    color = VynaraElevated,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(
                        1.dp,
                        if (isExpanded) VynaraAccentTeal.copy(alpha = 0.55f) else VynaraCardBorder
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .widthIn(max = 600.dp)
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { expandedMap[section.id] = !isExpanded }
                                .padding(horizontal = 16.dp, vertical = 14.dp)
                                .testTag("help_section_${section.id}"),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = section.title,
                                    style = MaterialTheme.typography.titleMedium.copy(fontSize = 14.5.sp)
                                )
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = section.summary,
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Icon(
                                imageVector = if (isExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                contentDescription = if (isExpanded) "Collapse section" else "Expand section",
                                tint = if (isExpanded) VynaraAccentTeal else VynaraTextMuted,
                                modifier = Modifier.size(22.dp)
                            )
                        }

                        AnimatedVisibility(
                            visible = isExpanded,
                            enter = expandVertically() + fadeIn(),
                            exit = shrinkVertically() + fadeOut()
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                HorizontalDivider(color = VynaraCardBorder, thickness = 1.dp)
                                Spacer(modifier = Modifier.height(2.dp))
                                section.bullets.forEach { bullet ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        Text(
                                            text = "•",
                                            color = VynaraAccentTeal,
                                            fontWeight = FontWeight.Bold
                                        )
                                        Text(
                                            text = bullet,
                                            style = MaterialTheme.typography.bodyMedium.copy(
                                                fontSize = 13.sp,
                                                lineHeight = 19.sp
                                            )
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            item { Spacer(modifier = Modifier.height(14.dp)) }
        }
    }
}

@Composable
private fun ContactUsScreen(
    onBack: () -> Unit
) {
    val repository = remember { ContactRepository() }
    val scope = rememberCoroutineScope()

    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var submitting by remember { mutableStateOf(false) }
    var statusMessage by remember { mutableStateOf<String?>(null) }
    var isSuccess by remember { mutableStateOf(false) }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = VynaraElevated,
        unfocusedContainerColor = VynaraElevated,
        focusedBorderColor = VynaraAccentTeal,
        unfocusedBorderColor = VynaraCardBorder,
        focusedTextColor = VynaraText,
        unfocusedTextColor = VynaraText,
        focusedPlaceholderColor = VynaraTextDim,
        unfocusedPlaceholderColor = VynaraTextDim,
        focusedLeadingIconColor = VynaraAccentTeal,
        unfocusedLeadingIconColor = VynaraTextMuted,
        cursorColor = VynaraAccentTeal
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.navigationBars)
    ) {
        TopSubBar(
            title = stringResource(R.string.contact_title),
            onBack = onBack
        )

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 600.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    text = stringResource(R.string.contact_subtitle),
                    style = MaterialTheme.typography.bodyMedium
                )

                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    placeholder = { Text("Name *") },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.Person,
                            contentDescription = "Name"
                        )
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    colors = fieldColors,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("contact_name_input")
                )

                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    placeholder = { Text("Email *") },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Outlined.MailOutline,
                            contentDescription = "Email"
                        )
                    },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    shape = RoundedCornerShape(12.dp),
                    colors = fieldColors,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("contact_email_input")
                )

                OutlinedTextField(
                    value = message,
                    onValueChange = { message = it },
                    placeholder = { Text("Message *") },
                    shape = RoundedCornerShape(12.dp),
                    colors = fieldColors,
                    minLines = 6,
                    maxLines = 10,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("contact_message_input")
                )

                if (statusMessage != null) {
                    Surface(
                        color = if (isSuccess) VynaraOk.copy(alpha = 0.14f) else VynaraErr.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(
                            1.dp,
                            if (isSuccess) VynaraOk.copy(alpha = 0.55f) else VynaraErr.copy(alpha = 0.55f)
                        ),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            if (isSuccess) {
                                Icon(
                                    imageVector = Icons.Filled.CheckCircle,
                                    contentDescription = "Success",
                                    tint = VynaraOk,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                            Text(
                                text = statusMessage.orEmpty(),
                                style = MaterialTheme.typography.bodySmall.copy(
                                    color = if (isSuccess) VynaraOk else VynaraErr
                                )
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(4.dp))

                Button(
                    onClick = {
                        if (submitting) return@Button
                        submitting = true
                        statusMessage = null
                        scope.launch {
                            when (val result = repository.sendMessage(name, email, message)) {
                                is ContactRepository.SubmitResult.Success -> {
                                    isSuccess = true
                                    statusMessage = "Message sent! Thank you for contacting Vineyard Tech."
                                    name = ""
                                    email = ""
                                    message = ""
                                }
                                is ContactRepository.SubmitResult.Error -> {
                                    isSuccess = false
                                    statusMessage = result.message
                                }
                            }
                            submitting = false
                        }
                    },
                    enabled = !submitting,
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = VynaraAccentTeal,
                        contentColor = VynaraBg
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                        .testTag("contact_send_button")
                ) {
                    if (submitting) {
                        CircularProgressIndicator(
                            color = VynaraBg,
                            strokeWidth = 2.dp,
                            modifier = Modifier.size(19.dp)
                        )
                    } else {
                        Icon(
                            imageVector = Icons.AutoMirrored.Outlined.Send,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = if (submitting) "Sending…" else "Send Message",
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp
                    )
                }
            }
        }
    }
}

@Composable
private fun TopSubBar(
    title: String,
    onBack: () -> Unit
) {
    Surface(
        color = VynaraBg.copy(alpha = 0.96f),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.testTag("subscreen_back_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = "Back",
                        tint = VynaraText
                    )
                }
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleLarge.copy(fontSize = 18.sp),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            HorizontalDivider(color = VynaraCardBorder, thickness = 1.dp)
        }
    }
}

@Composable
private fun HelpBottomNavBar(
    onSelectWebTab: (String) -> Unit,
    onSelectHelp: () -> Unit
) {
    Surface(
        color = VynaraBg.copy(alpha = 0.98f),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column {
            HorizontalDivider(color = VynaraCardBorder, thickness = 1.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.navigationBars)
                    .height(62.dp)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                BottomNavItem(
                    label = "Builder",
                    icon = Icons.Outlined.ViewInAr,
                    active = false,
                    onClick = { onSelectWebTab("builder") },
                    modifier = Modifier.weight(1f)
                )
                BottomNavItem(
                    label = "Code",
                    icon = Icons.Filled.Code,
                    active = false,
                    onClick = { onSelectWebTab("code") },
                    modifier = Modifier.weight(1f)
                )
                BottomNavItem(
                    label = "Settings",
                    icon = Icons.Outlined.Tune,
                    active = false,
                    onClick = { onSelectWebTab("settings") },
                    modifier = Modifier.weight(1f)
                )
                BottomNavItem(
                    label = "Help",
                    icon = Icons.AutoMirrored.Outlined.HelpOutline,
                    active = true,
                    onClick = onSelectHelp,
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }
}

@Composable
private fun BottomNavItem(
    label: String,
    icon: ImageVector,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val tint = if (active) VynaraAccent else VynaraTextMuted
    Column(
        modifier = modifier
            .height(52.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(if (active) VynaraAccent.copy(alpha = 0.1f) else Color.Transparent)
            .clickable(onClick = onClick)
            .testTag("help_nav_${label.lowercase()}"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = tint,
            modifier = Modifier.size(21.dp)
        )
        Spacer(modifier = Modifier.height(3.dp))
        Text(
            text = label,
            color = tint,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1
        )
    }
}
